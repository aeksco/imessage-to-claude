import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { FILTER_HANDLE } from "./config.ts";

// // // //

const DB_PATH = path.join(os.homedir(), "Library", "Messages", "chat.db");

// iMessage stores dates as nanoseconds since the "Mac absolute time" epoch
// (2001-01-01 00:00:00 UTC). Older databases used seconds. We detect which
// by magnitude and normalize to a JS Date.
const MAC_EPOCH_UNIX_SECONDS = 978_307_200;

export function macTimeToDate(raw: number | bigint | null): Date | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === "bigint" ? Number(raw) : raw;
  if (!n) return null;
  // Nanosecond timestamps are ~1e18; second timestamps are ~7e8.
  const seconds = n > 1e11 ? n / 1e9 : n;
  return new Date((seconds + MAC_EPOCH_UNIX_SECONDS) * 1000);
}

// Modern macOS often leaves the `text` column NULL and stores the body inside
// `attributedBody`, an NSAttributedString serialized as a typedstream blob.
// This is a best-effort extractor good enough for exploration — it finds the
// "NSString" class marker and reads the length-prefixed UTF-8 payload after it.
export function decodeAttributedBody(buf: Uint8Array | null): string | null {
  if (!buf || buf.length === 0) return null;
  const b = Buffer.from(buf);
  const marker = b.indexOf("NSString", 0, "utf8");
  if (marker === -1) return null;

  // After "NSString" the stream contains a class/version preamble, then a
  // '+' (0x2b) byte, then a length, then the raw string bytes.
  const plus = b.indexOf(0x2b, marker + "NSString".length);
  if (plus === -1) return null;

  let i = plus + 1;
  let len = b[i];
  i += 1;
  // Length can be a varint-ish escape: 0x81 => next 2 bytes LE, 0x82 => 4 bytes LE.
  if (len === 0x81) {
    len = b.readUInt16LE(i);
    i += 2;
  } else if (len === 0x82) {
    len = b.readUInt32LE(i);
    i += 4;
  }
  if (len <= 0 || i + len > b.length) return null;
  const text = b.toString("utf8", i, i + len);
  return text.length ? text : null;
}

export interface MessageRow {
  rowid: number | bigint;
  guid: string;
  text: string | null;
  attributedBody: Uint8Array | null;
  date: number | bigint;
  is_from_me: number | bigint;
  handle: string | null;
  service: string | null;
}

// Resolve a message's visible text, falling back to the attributedBody blob.
export function messageText(row: MessageRow): string | null {
  return row.text?.trim() || decodeAttributedBody(row.attributedBody) || null;
}

export function openReadonlyDb(dbPath: string = DB_PATH): DatabaseSync {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (err) {
    console.error(`\nCould not open the iMessage database at:\n  ${dbPath}\n`);
    console.error((err as Error).message);
    console.error(
      "\nOn macOS this is almost always a Full Disk Access issue.\n" +
        "Grant Full Disk Access to your terminal app:\n" +
        "  System Settings → Privacy & Security → Full Disk Access → enable your terminal (Terminal / iTerm / VS Code)\n" +
        "then fully quit and reopen it and run the script again.\n",
    );
    process.exit(1);
  }
}

interface QueryOpts {
  // Contact to scope to. Defaults to FILTER_HANDLE. Pass null to read all.
  handle?: string | null;
  // Max rows (newest first). Omit for the entire thread.
  limit?: number | null;
}

// Fetch messages newest-first. When scoped to a handle, this restricts to
// messages whose chat/conversation includes that handle — capturing BOTH
// directions of the thread and working even on macOS versions where sent
// messages store handle_id = 0. The IN subqueries avoid duplicate rows in
// group chats.
export function queryThread(db: DatabaseSync, opts: QueryOpts = {}): MessageRow[] {
  const filter = (opts.handle === undefined ? FILTER_HANDLE : opts.handle)?.trim() || null;
  const limit = opts.limit ?? null;

  const whereClause = filter
    ? `WHERE m.ROWID IN (
           SELECT cmj.message_id FROM chat_message_join cmj
           WHERE cmj.chat_id IN (
             SELECT chj.chat_id FROM chat_handle_join chj
             JOIN handle hh ON hh.ROWID = chj.handle_id
             WHERE hh.id = ?
           )
         )`
    : "";
  const limitClause = limit != null ? "LIMIT ?" : "";

  const stmt = db.prepare(
    `SELECT
         m.ROWID            AS rowid,
         m.guid             AS guid,
         m.text             AS text,
         m.attributedBody   AS attributedBody,
         m.date             AS date,
         m.is_from_me       AS is_from_me,
         h.id               AS handle,
         m.service          AS service
       FROM message m
       LEFT JOIN handle h ON h.ROWID = m.handle_id
       ${whereClause}
       ORDER BY m.date DESC
       ${limitClause}`,
  );

  // iMessage `date` is nanoseconds (~1e18), which overflows a JS number.
  // Read integer columns as BigInt so the query doesn't throw RangeError.
  stmt.setReadBigInts(true);

  const params: (string | number)[] = [];
  if (filter) params.push(filter);
  if (limit != null) params.push(limit);

  return stmt.all(...params) as unknown as MessageRow[];
}
