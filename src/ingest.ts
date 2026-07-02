import type { StatementSync } from "node:sqlite";
import { openDatastore, DATASTORE_PATH, type StoredMessage } from "./datastore.ts";
import { ingestToTaskly } from "./ingest-to-taskly.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Stub ingestion logic. Later this will do the real work (e.g. create a task
// from the message). For now it always "succeeds" after a 10s delay.
async function ingestMessage(message: StoredMessage): Promise<{ ingested: boolean }> {
  // await delay(10_000);
  // return { ingested: true };
  if (!message.text) {
    return Promise.resolve({ ingested: true });
  }

  const result = await ingestToTaskly(message.text, true);
  
  return { ingested: result.ingest };
}

// Called once per row. If the message hasn't been ingested yet, run the
// ingestion logic and, on success, flip its `ingested` flag in the datastore.
async function processMessage(markIngested: StatementSync, message: StoredMessage): Promise<void> {
  const preview = (message.text ?? "").replace(/\s+/g, " ").slice(0, 50);
  const shortGuid = message.guid.slice(0, 8);

  if (message.ingested) {
    // console.log(`- skip ${shortGuid} (already ingested)  ${JSON.stringify(preview)}`);
    return;
  }

  console.log(`> ingesting ${shortGuid}  ${JSON.stringify(preview)} …`);
  const result = await ingestMessage(message);

  if (result.ingested) {
    // Guard on ingested = 0 so we don't clobber a flag another client set
    // while we were working. Stamp ingested_at at the moment we flip it.
    markIngested.run(new Date().toISOString(), message.guid);
    console.log(`  ✓ ${shortGuid} marked ingested`);
  } else {
    console.log(`  … ${shortGuid} not ingested; will retry on a later run`);
  }
}

async function main(): Promise<void> {
  const db = openDatastore();

  // Snapshot the rows up front, then iterate one at a time (sequentially).
  const rows = db
    .prepare("SELECT guid, id, date, text, ingested FROM messages ORDER BY date ASC")
    .all() as unknown as StoredMessage[];

  const markIngested = db.prepare(
    "UPDATE messages SET ingested = 1, ingested_at = ? WHERE guid = ? AND ingested = 0",
  );

  console.log(`Ingesting from ${DATASTORE_PATH} (${rows.length} messages)\n`);

  for (const message of rows) {
    await processMessage(markIngested, message);
  }

  const remaining = (db.prepare("SELECT COUNT(*) AS n FROM messages WHERE ingested = 0").get() as { n: number }).n;
  db.close();

  console.log(`\nDone. ${remaining} message(s) still not ingested.`);
}

main();
