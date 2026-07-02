import { spawn } from "node:child_process";
import { mkdirSync, createWriteStream, type WriteStream } from "node:fs";
import { join } from "node:path";
import { SYSTEM_PROMPT, ALLOWED_TOOLS } from "../config.ts";

// // // // 

/**
 * Schema that constrains Claude's FINAL answer (not its tool calls). Claude
 * Code fills this and exposes it on the result event's `structured_output`.
 */
const OUTPUT_SCHEMA = JSON.stringify({
  type: "object",
  properties: { ingest: { type: "boolean" } },
  required: ["ingest"],
  additionalProperties: false,
});

/** Directory for run logs when logging is enabled. */
const LOG_DIR = "./logs";

/** Abort the run if it hasn't finished in this many milliseconds. */
const TIMEOUT_MS = 120_000;

export interface IngestResult {
  ingest: boolean;
}

/**
 * Pass `message` to Claude Code in headless mode, let it run any matching MCP
 * action, and resolve once it exits.
 *
 * @param message  The message to route/ingest.
 * @param log      When true, streams a readable, real-time log of what Claude
 *                 is doing to the console AND mirrors it to a timestamped file
 *                 under ./logs/.
 *
 * `ingest` reflects Claude's own report of whether it performed an ingestion
 * (via structured output). Any failure — missing `claude` binary, non-zero
 * exit, denied tool, timeout, error result, or absent/false structured output
 * — resolves to `ingest: false`.
 */
export async function ingestToTaskly(
  message: string,
  log?: boolean,
): Promise<IngestResult> {
  return new Promise((resolve) => {
    // --- logging sink: console + optional ./logs/<timestamp>.log ---------
    let fileStream: WriteStream | null = null;
    if (log) {
      mkdirSync(LOG_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      fileStream = createWriteStream(join(LOG_DIR, `ingest-${stamp}.log`), {
        flags: "a",
      });
      fileStream.write(`# ingest ${new Date().toISOString()}\n# message: ${message}\n`);
    }
    const sink = (line: string) => {
      console.log(line);
      fileStream?.write(line + "\n");
    };

    const args = [
      "-p", message,
      "--append-system-prompt", SYSTEM_PROMPT,
      "--allowedTools", ALLOWED_TOOLS.join(","),
      "--permission-mode", "dontAsk",
      // Constrain the final answer to { ingest: boolean }. Surfaces on the
      // result event as `structured_output`. Tool/MCP calls are unaffected.
      "--json-schema", OUTPUT_SCHEMA,
      // stream-json emits one complete JSON event per line as work happens.
      // It requires --verbose. We parse every line to find the final result,
      // and (when `log` is on) print each event for live visibility.
      "--output-format", "stream-json",
      "--verbose",
    ];

    // spawn with an args array (no shell) so `message` can't be interpreted
    // as shell syntax, whatever characters it contains.
    const child = spawn("claude", args, { stdio: ["ignore", "pipe", "pipe"] });

    let buffer = "";
    let stderr = "";
    let resultEvent: any = null;
    let settled = false;

    const done = (result: IngestResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fileStream?.end();
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      console.error(`ingest: timed out after ${TIMEOUT_MS}ms`);
      done({ ingest: false });
    }, TIMEOUT_MS);

    const handleLine = (line: string) => {
      let evt: any;
      try {
        evt = JSON.parse(line);
      } catch {
        return; // ignore any non-JSON noise
      }
      if (evt.type === "result") resultEvent = evt;
      if (log) logEvent(evt, sink);
    };

    // stream-json is newline-delimited; buffer partial chunks and split on \n.
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) handleLine(line);
      }
    });

    child.stderr.on("data", (chunk) => (stderr += chunk));

    // Fires if the binary can't be launched at all (e.g. not on PATH).
    child.on("error", (err) => {
      console.error("ingest: failed to launch claude:", err.message);
      done({ ingest: false });
    });

    child.on("close", (code) => {
      if (buffer.trim()) handleLine(buffer.trim()); // flush any trailing line
      if (code !== 0 && stderr.trim()) console.error(stderr.trim());
      done({ ingest: resolveIngest(code, resultEvent) });
    });
  });
}

/**
 * Decide the final `ingest` flag. Hard-fails to false on any process error,
 * then trusts Claude's structured output, with a text-parse fallback in case a
 * given Claude Code version doesn't surface structured_output on the stream.
 */
function resolveIngest(code: number | null, result: any): boolean {
  const ok =
    code === 0 && result?.subtype === "success" && result?.is_error === false;
  if (!ok) return false;

  const structured = result.structured_output;
  if (structured && typeof structured.ingest === "boolean") {
    return structured.ingest;
  }
  // Fallback: some versions put the schema-shaped JSON in `result` text only.
  try {
    const parsed = JSON.parse(result.result);
    if (typeof parsed?.ingest === "boolean") return parsed.ingest;
  } catch {
    /* not JSON */
  }
  console.error("ingest: no structured 'ingest' flag found; defaulting to false");
  return false;
}

/** Print a single stream-json event in a readable, one-line-per-event form. */
function logEvent(evt: any, sink: (line: string) => void): void {
  switch (evt.type) {
    case "system":
      if (evt.subtype === "init") {
        const servers =
          (evt.mcp_servers ?? [])
            .map((s: any) => `${s.name}(${s.status})`)
            .join(", ") || "none";
        sink(`[init]   model=${evt.model ?? "?"}  mcp=${servers}`);
      }
      break;
    case "assistant":
      for (const block of evt.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) {
          sink(`[claude] ${block.text.trim()}`);
        } else if (block.type === "tool_use") {
          sink(`[tool →] ${block.name} ${JSON.stringify(block.input)}`);
        }
      }
      break;
    case "user":
      for (const block of evt.message?.content ?? []) {
        if (block.type === "tool_result") {
          const text = Array.isArray(block.content)
            ? block.content.map((c: any) => c.text ?? "").join(" ")
            : String(block.content ?? "");
          sink(`[tool ←] ${text.slice(0, 200)}`);
        }
      }
      break;
    case "result":
      sink(
        `[result] ${evt.subtype}  (${evt.num_turns ?? "?"} turns, ` +
          `$${evt.total_cost_usd ?? 0})  ingest=${evt.structured_output?.ingest}`,
      );
      break;
  }
}

/**
 * USAGE
 * -----
 * Requires the Claude Code CLI installed and authenticated, and your MCP
 * server configured (locally in .mcp.json is most reliable for headless runs).
 *
 * As a library:
 *   import { ingest } from "./ingest";
 *
 *   // quiet (default)
 *   const { ingest: ok } = await ingest("https://youtube.com/watch?v=abc123");
 *
 *   // with live streaming log to console + ./logs/ingest-<timestamp>.log
 *   const res = await ingest("https://youtube.com/watch?v=abc123", true);
 *   console.log(res.ingest);
 *
 * From the command line (run with a TS runner like tsx). Pass --log to enable
 * console + file logging:
 *   npx tsx ingest.ts "https://youtube.com/watch?v=abc123"          # quiet
 *   npx tsx ingest.ts "https://youtube.com/watch?v=abc123" --log    # verbose
 *
 * Runs as an ES module (uses import.meta). Use tsx, or set "type": "module"
 * in package.json if you compile it. Delete the block below to import only.
 */
// if (import.meta.url === `file://${process.argv[1]}`) {
//   const message = process.argv[2];
//   const log = process.argv.includes("--log");
//   if (!message) {
//     console.error('Usage: tsx ingest.ts "<message>" [--log]');
//     process.exit(2);
//   }
//   ingest(message, log).then(({ ingest }) => {
//     console.log(JSON.stringify({ ingest }));
//     process.exit(ingest ? 0 : 1);
//   });
// }