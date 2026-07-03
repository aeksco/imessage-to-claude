# imessage-to-claude

A small sample pipeline that mirrors an iMessage conversation from your local
`~/Library/Messages/chat.db` into a SQLite datastore, then routes each new
message to a **Claude Code** agent. Reads of `chat.db` are **read-only**
(`readonly: true`, never writes).

Built as a learning example — the interesting parts are reading the macOS
`chat.db`, a two-stage sync → ingest pipeline, and driving Claude Code headless
with MCP tools.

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

Change the target contact in `src/config.ts` (`FILTER_HANDLE`). Override the
datastore path with `MESSAGES_DB=/path/to.db`. Poll faster for testing with
`POLL_INTERVAL_MS=5000 pnpm sync:poll` or
`INGEST_POLL_INTERVAL_MS=5000 pnpm ingest:poll`.

## Layout

```
src/
  config.ts        tunables: FILTER_HANDLE (contact), SYSTEM_PROMPT + ALLOWED_TOOLS (ingest agent)
  chat-db.ts       read the macOS Messages chat.db (read-only source of truth)
  datastore.ts     the local messages.db (schema, open, StoredMessage)
  sync/
    sync.ts        chat.db → messages.db (one-shot; `pnpm sync`)
    poll.ts        run sync on an interval (`pnpm sync:poll`)
  ingest/
    ingest.ts      walk messages.db, ingest un-ingested rows (`pnpm ingest`)
    poll.ts        run ingest on an interval (`pnpm ingest:poll`)
    taskly.ts      drive Claude Code headless to route a message via Taskly MCP
```

`sync/` and `ingest/` each hold a one-shot command plus its poller; shared
modules (`chat-db`, `datastore`, `config`) sit at the top level.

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
