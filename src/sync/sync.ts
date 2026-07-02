import { openReadonlyDb, queryThread, macTimeToDate, messageText } from "../chat-db.ts";
import { openDatastore, DATASTORE_PATH } from "../datastore.ts";
import { FILTER_HANDLE } from "../config.ts";

// // // //

export interface SyncStats {
  inThread: number;
  existing: number;
  appended: number;
}

export function syncOnce(): SyncStats {
  const source = openReadonlyDb();
  // Entire thread (no limit), newest-first.
  const rows = queryThread(source, {});
  source.close();

  const store = openDatastore();
  const existing = (store.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;

  // ON CONFLICT DO NOTHING makes this idempotent: only brand-new guids are
  // inserted, so existing rows — and their `ingested` flag — are never touched.
  const insert = store.prepare(
    `INSERT INTO messages (guid, id, date, text, ingested)
     VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(guid) DO NOTHING`,
  );

  let appended = 0;
  // IMMEDIATE takes the write lock up front so concurrent writers queue behind
  // busy_timeout rather than racing. One transaction for the whole batch.
  store.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const when = macTimeToDate(row.date);
      const result = insert.run(
        row.guid,
        Number(row.rowid),
        when ? when.toISOString() : null,
        messageText(row),
      );
      if (Number(result.changes) > 0) appended += 1;
    }
    store.exec("COMMIT");
  } catch (err) {
    store.exec("ROLLBACK");
    store.close();
    throw err;
  }
  store.close();

  console.log(`Synced conversation with ${FILTER_HANDLE ?? "(all contacts)"}`);
  console.log(`  messages in thread:   ${rows.length}`);
  console.log(`  already in datastore: ${existing}`);
  console.log(`  newly appended:       ${appended}`);
  console.log(`  datastore:            ${DATASTORE_PATH}`);

  return { inThread: rows.length, existing, appended };
}

// Only auto-run when invoked directly (e.g. `pnpm sync`), not when imported by
// the poller.
if (import.meta.main) {
  syncOnce();
}
