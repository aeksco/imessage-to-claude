import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// The parallel datastore: a local SQLite DB. Using SQLite (rather than a JSON
// file) lets multiple clients read/write concurrently without racing to
// overwrite each other with stale data. Path is resolved relative to this file
// so it works regardless of the working directory; override with MESSAGES_DB.
export const DATASTORE_PATH = process.env.MESSAGES_DB
  ? path.resolve(process.env.MESSAGES_DB)
  : path.join(import.meta.dirname, "..", "data", "messages.db");

// Open (creating if needed) the datastore for read/write and ensure its schema.
export function openDatastore(): DatabaseSync {
  fs.mkdirSync(path.dirname(DATASTORE_PATH), { recursive: true });
  const db = new DatabaseSync(DATASTORE_PATH);

  // WAL: concurrent readers don't block, and a single writer holds the lock.
  // busy_timeout: if another client is mid-write, wait up to 5s for the lock
  // instead of failing immediately with SQLITE_BUSY.
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA synchronous = NORMAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      guid         TEXT PRIMARY KEY,      -- stable, globally-unique message id (dedup key)
      id           INTEGER,               -- message ROWID from chat.db
      date         TEXT,                  -- ISO 8601
      text         TEXT,
      ingested     INTEGER NOT NULL DEFAULT 0,  -- our flag; 0 = false until handled downstream
      ingested_at  TEXT                   -- ISO 8601; NULL until ingested, set when flipped to 1
    )
  `);
  // Fast lookups for the common "give me everything not yet ingested" query.
  db.exec("CREATE INDEX IF NOT EXISTS idx_messages_ingested ON messages(ingested)");
  // Sort/filter by most-recently-ingested.
  db.exec("CREATE INDEX IF NOT EXISTS idx_messages_ingested_at ON messages(ingested_at)");

  return db;
}

export interface StoredMessage {
  guid: string;
  id: number;
  date: string | null;
  text: string | null;
  ingested: number; // 0 | 1 (SQLite has no boolean type)
  ingested_at: string | null; // ISO 8601; null until ingested
}
