import { syncOnce } from "./sync.ts";

// How often to poll, in milliseconds. Override for testing, e.g.
//   POLL_INTERVAL_MS=5000 pnpm poll
const INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS) || 60_000;

function tick(): void {
  const ts = new Date().toLocaleTimeString();
  console.log(`\n[${ts}] ---- polling ----`);
  try {
    // syncOnce is fully synchronous (node:sqlite + fs are blocking), so ticks
    // can never overlap or interleave, even if one run is slow.
    syncOnce();
  } catch (err) {
    // Keep the loop alive across transient errors (e.g. DB briefly locked).
    console.error(`[${ts}] sync failed:`, (err as Error).message);
  }
}

console.log(`Polling \`pnpm sync\` every ${INTERVAL_MS / 1000}s. Press Ctrl+C to stop.`);

tick(); // run immediately, then on the interval
const timer = setInterval(tick, INTERVAL_MS);

process.on("SIGINT", () => {
  clearInterval(timer);
  console.log("\nStopping poller.");
  process.exit(0);
});
