# imessage-callbacks

Exploratory tooling that mirrors an iMessage conversation from your local
`~/Library/Messages/chat.db` into a small SQLite datastore and ingests the
messages. Reads of `chat.db` are **read-only** (`readonly: true`, never writes).

## Requirements

- **Node.js 24+** — uses the built-in `node:sqlite` (no native modules) and runs
  TypeScript directly via type-stripping (no build step).
- **Full Disk Access** for your terminal (see below).

## Commands

```sh
pnpm sync         # scrape the whole conversation into data/messages.db (idempotent)
pnpm sync:poll    # run `sync` every 60s until you Ctrl+C
pnpm ingest       # process each not-yet-ingested message once, then exit
pnpm ingest:poll  # run `ingest` every 60s (after each run completes) until Ctrl+C
```

Change the target contact in `src/imessage.ts` (`FILTER_HANDLE`). Override the
datastore path with `MESSAGES_DB=/path/to.db`. Poll faster for testing with
`POLL_INTERVAL_MS=5000 pnpm sync:poll` or
`INGEST_POLL_INTERVAL_MS=5000 pnpm ingest:poll`.

### The datastore (`data/messages.db`)

A local SQLite DB — safer than a JSON file when multiple clients read/write
concurrently (no lost-update races). It runs in **WAL** mode with a 5s
`busy_timeout`, so readers never block and writers queue for the lock instead of
erroring.

```sql
CREATE TABLE messages (
  guid         TEXT PRIMARY KEY,           -- stable message id (dedup key)
  id           INTEGER,                    -- message ROWID from chat.db
  date         TEXT,                       -- ISO 8601
  text         TEXT,
  ingested     INTEGER NOT NULL DEFAULT 0, -- 0 = false until handled downstream
  ingested_at  TEXT                        -- ISO 8601; NULL until ingested, set when flipped to 1
);
```

`sync` is idempotent via `INSERT … ON CONFLICT(guid) DO NOTHING`: re-running only
inserts brand-new messages and never disturbs the `ingested` flag on existing
rows.

`ingest` iterates the rows one at a time; for each not-yet-ingested message it
calls `ingestMessage()` and, on success, flips `ingested = 1` and stamps
`ingested_at` with the current time (sort by it, `ORDER BY ingested_at DESC`, for
most-recently-ingested first). The update is guarded (`… AND ingested = 0`) so it
won't clobber the flag/timestamp a concurrent client already set.

## ⚠️ Full Disk Access (required)

`~/Library/Messages/` is protected by macOS TCC. Without Full Disk Access the
script fails to open the DB with `unable to open database file` /
`Operation not permitted`. To fix:

1. **System Settings → Privacy & Security → Full Disk Access**
2. Enable the app that runs the script — **Terminal**, **iTerm**, or **VS Code**
   (whatever launches the command).
3. **Fully quit and reopen** that app, then run the command again.

## Notes

- Dates in `chat.db` are nanoseconds since the Mac epoch (2001-01-01); they're
  converted to ISO 8601 / local time.
- Modern macOS often leaves the `text` column `NULL` and stores the body in the
  `attributedBody` blob (a serialized `NSAttributedString`). There's a
  best-effort decoder for that; some reactions/attachments will still show no text.
