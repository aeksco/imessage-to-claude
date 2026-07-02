import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

// Gap between ingest runs, in milliseconds. Override for testing, e.g.
//   INGEST_POLL_INTERVAL_MS=5000 pnpm ingest:poll
const INTERVAL_MS = Number(process.env.INGEST_POLL_INTERVAL_MS) || 60_000;

// Run ingest.ts as-is in a child process — no changes to ingest.ts required.
const INGEST_SCRIPT = path.join(import.meta.dirname, "ingest.ts");

let stopping = false;
let current: ChildProcess | null = null;
let timer: NodeJS.Timeout | null = null;

function scheduleNext(): void {
  if (stopping) return;
  console.log(`  next ingest run in ${INTERVAL_MS / 1000}s\n`);
  timer = setTimeout(runOnce, INTERVAL_MS);
}

function runOnce(): void {
  const ts = new Date().toLocaleTimeString();
  console.log(`[${ts}] ==== starting ingest ====`);

  // stdio: "inherit" so the child's output streams straight through.
  // env: process.env forwards overrides like MESSAGES_DB to the child.
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", INGEST_SCRIPT], {
    stdio: "inherit",
    env: process.env,
  });
  current = child;

  child.on("error", (err) => {
    console.error(`  failed to start ingest: ${err.message}`);
    current = null;
    scheduleNext();
  });

  // Wait for the run to finish before scheduling the next one, so long ingest
  // runs can never overlap and race on the datastore.
  child.on("exit", (code, signal) => {
    current = null;
    if (stopping) return;
    const done = new Date().toLocaleTimeString();
    console.log(`[${done}] ingest finished (${signal ? `signal ${signal}` : `exit code ${code}`})`);
    scheduleNext();
  });
}

console.log(`Polling \`pnpm ingest\` every ${INTERVAL_MS / 1000}s (measured after each run completes). Press Ctrl+C to stop.\n`);
runOnce();

process.on("SIGINT", () => {
  stopping = true;
  if (timer) clearTimeout(timer);
  if (current) current.kill("SIGINT");
  console.log("\nStopping ingest poller.");
  process.exit(0);
});
