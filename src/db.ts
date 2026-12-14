import { DatabaseSync } from "node:sqlite";
import { DB_PATH, ensureDirs } from "./paths.js";

export type ChatType = "group" | "user";
export type MsgKind = "text" | "image" | "file" | "video" | "voice" | "link" | "sticker" | "other";

export interface MessageRow {
  id: number;
  chat_id: string;
  chat_name: string | null;
  chat_type: ChatType;
  ts: number;
  sender_id: string;
  sender_name: string | null;
  is_self: number;
  kind: MsgKind;
  text: string;
  file_name: string | null;
  file_url: string | null;
  file_path: string | null;
  raw?: string | null;
}

export interface NewMessage {
  chatId: string;
  chatType: ChatType;
  /** stable dedupe key: global msgId, or "c<cliMsgId>" when Zalo gave none */
  key: string;
  ts: number;
  senderId: string;
  senderName?: string | null;
  isSelf: boolean;
  kind: MsgKind;
  text: string;
  fileName?: string | null;
  fileUrl?: string | null;
  raw?: unknown;
}

let db: DatabaseSync | null = null;

export function openDb(path = DB_PATH): DatabaseSync {
  if (db) return db;
  ensureDirs();
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT,
      member_count INTEGER,
      last_ts INTEGER NOT NULL DEFAULT 0,
      backfilled_to INTEGER            -- oldest ts we have pulled from Zalo's cloud
    );
    CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      key TEXT NOT NULL,
      ts INTEGER NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT,
      is_self INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      file_name TEXT,
      file_url TEXT,
      file_path TEXT,
      raw TEXT,
      UNIQUE (chat_id, key)
    );
    CREATE INDEX IF NOT EXISTS messages_chat_ts ON messages (chat_id, ts);
    CREATE INDEX IF NOT EXISTS messages_ts ON messages (ts);
    -- unicode61 with remove_diacritics: "chinh tri" finds "chính trị"
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      text, sender_name, file_name, tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS topics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      keywords TEXT NOT NULL,            -- JSON array of words/phrases (matched without accents)
      pos INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS briefs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at INTEGER NOT NULL,
      until_id INTEGER NOT NULL,         -- highest message id when the brief was saved
      payload TEXT NOT NULL              -- JSON, see BriefPayload in workspace.ts
    );
    CREATE TABLE IF NOT EXISTS file_notes (
      message_id INTEGER PRIMARY KEY,
      note TEXT NOT NULL,
      topic TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  for (const col of ["chats ADD COLUMN pref TEXT", "chats ADD COLUMN avatar TEXT", "chats ADD COLUMN avatar_mix TEXT", "people ADD COLUMN avatar TEXT"]) {
    try { db.exec(`ALTER TABLE ${col}`); } catch { /* column exists */ }
  }
  return db;
}

export type ChatPref = "watch" | "mute" | null;
export function setChatPref(id: string, pref: ChatPref): void {
  openDb().prepare("UPDATE chats SET pref = ? WHERE id = ?").run(pref, id);
}

export function kvGet(k: string): string | null {
  const r = openDb().prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: string } | undefined;
  return r?.v ?? null;
}
export function kvSet(k: string, v: string): void {
  openDb().prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
}

export function upsertChat(id: string, type: ChatType, patch: { name?: string | null; memberCount?: number | null; lastTs?: number } = {}): void {
  openDb()
    .prepare(
      `INSERT INTO chats (id, type, name, member_count, last_ts) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = COALESCE(excluded.name, chats.name),
         member_count = COALESCE(excluded.member_count, chats.member_count),
         last_ts = MAX(chats.last_ts, excluded.last_ts)`,
    )
    .run(id, type, patch.name ?? null, patch.memberCount ?? null, patch.lastTs ?? 0);
}

/**
 * Real pictures from Zalo's directory. A group without its own picture gets up to four member photos,
 * which is how Zalo itself draws such a group. Empty values leave what is stored.
 */
export function setChatAvatar(id: string, avatar: string | null | undefined, mix?: string[]): void {
  const m = (mix ?? []).filter(isImageUrl).slice(0, 4);
  openDb()
    .prepare("UPDATE chats SET avatar = COALESCE(?, avatar), avatar_mix = COALESCE(?, avatar_mix) WHERE id = ?")
    .run(isImageUrl(avatar) ? avatar : null, m.length ? JSON.stringify(m) : null, id);
}

export function setPersonAvatar(id: string, name: string | null | undefined, avatar: string | null | undefined): void {
  if (!isImageUrl(avatar)) return;
  openDb()
    .prepare("INSERT INTO people (id, name, avatar) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET avatar = excluded.avatar, name = COALESCE(excluded.name, people.name)")
    .run(id, name || null, avatar);
}

/** Only http(s) picture links are kept; Zalo uses empty strings and default-avatar paths for "no photo". */
export function isImageUrl(u: string | null | undefined): u is string {
  return typeof u === "string" && /^https?:\/\//.test(u) && !/default|avatar_default/i.test(u);
}

export interface ChatImage { avatar: string | null; mix: string[] }
export function chatImage(id: string): ChatImage {
  const r = openDb().prepare("SELECT avatar, avatar_mix AS mix FROM chats WHERE id = ?").get(id) as { avatar: string | null; mix: string | null } | undefined;
  let mix: string[] = [];
  try { mix = r?.mix ? (JSON.parse(r.mix) as string[]) : []; } catch { /* bad json */ }
  return { avatar: r?.avatar ?? null, mix };
}
export function personAvatar(id: string): string | null {
  const r = openDb().prepare("SELECT avatar FROM people WHERE id = ?").get(id) as { avatar: string | null } | undefined;
  return r?.avatar ?? null;
}

export function upsertPerson(id: string, name: string | null | undefined): void {
  if (!name) return;
  openDb()
    .prepare("INSERT INTO people (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name")
    .run(id, name);
}

/** Returns the new row id, or null when the message was already stored. */
export function insertMessage(m: NewMessage): number | null {
  const d = openDb();
  upsertChat(m.chatId, m.chatType, { lastTs: m.ts });
  if (m.senderName) upsertPerson(m.senderId, m.senderName);
  const senderName = m.senderName ?? personName(m.senderId);
  const r = d
    .prepare(
      `INSERT OR IGNORE INTO messages (chat_id, key, ts, sender_id, sender_name, is_self, kind, text, file_name, file_url, raw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      m.chatId, m.key, m.ts, m.senderId, senderName, m.isSelf ? 1 : 0, m.kind, m.text,
      m.fileName ?? null, m.fileUrl ?? null, m.raw === undefined ? null : JSON.stringify(m.raw),
    );
  if (Number(r.changes) === 0) return null;
  const id = Number(r.lastInsertRowid);
  d.prepare("INSERT INTO messages_fts (rowid, text, sender_name, file_name) VALUES (?, ?, ?, ?)").run(
    id, m.text, senderName ?? "", m.fileName ?? "",
  );
  return id;
}

export function personName(id: string): string | null {
  const r = openDb().prepare("SELECT name FROM people WHERE id = ?").get(id) as { name: string | null } | undefined;
  return r?.name ?? null;
}

export function setFilePath(rowId: number, path: string): void {
  openDb().prepare("UPDATE messages SET file_path = ? WHERE id = ?").run(path, rowId);
}

export const SELECT_MSG = `
  SELECT m.id, m.chat_id, c.name AS chat_name, c.type AS chat_type, m.ts, m.sender_id,
         m.sender_name, m.is_self, m.kind, m.text, m.file_name, m.file_url, m.file_path, m.raw
  FROM messages m JOIN chats c ON c.id = m.chat_id`;

export function getMessages(opts: { chatId?: string; sinceTs?: number; untilTs?: number; afterId?: number; kinds?: MsgKind[]; limit?: number; order?: "asc" | "desc" }): MessageRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (opts.chatId) { where.push("m.chat_id = ?"); args.push(opts.chatId); }
  if (opts.sinceTs) { where.push("m.ts >= ?"); args.push(opts.sinceTs); }
  if (opts.untilTs) { where.push("m.ts <= ?"); args.push(opts.untilTs); }
  if (opts.afterId) { where.push("m.id > ?"); args.push(opts.afterId); }
  if (opts.kinds?.length) { where.push(`m.kind IN (${opts.kinds.map(() => "?").join(",")})`); args.push(...opts.kinds); }
  const order = opts.order === "desc" ? "DESC" : "ASC";
  const sql = `${SELECT_MSG} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY m.ts ${order}, m.id ${order} LIMIT ?`;
  args.push(opts.limit ?? 100);
  return openDb().prepare(sql).all(...args) as unknown as MessageRow[];
}

export function getMessage(id: number): MessageRow | null {
  return (openDb().prepare(`${SELECT_MSG} WHERE m.id = ?`).get(id) as unknown as MessageRow | undefined) ?? null;
}

/** FTS query from free text: each word becomes a prefix term, so partial Vietnamese words still match. */
export function toFtsQuery(q: string): string {
  const words = q.normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.map((w) => `"${w.replace(/"/g, "")}"*`).join(" ");
}

export function searchMessages(q: string, opts: { chatId?: string; sinceTs?: number; limit?: number } = {}): MessageRow[] {
  const words = q.normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return [];
  const limit = opts.limit ?? 30;
  const run = (fts: string, n: number): MessageRow[] => {
    const where = ["messages_fts MATCH ?"];
    const args: (string | number)[] = [fts];
    if (opts.chatId) { where.push("m.chat_id = ?"); args.push(opts.chatId); }
    if (opts.sinceTs) { where.push("m.ts >= ?"); args.push(opts.sinceTs); }
    args.push(n);
    const sql = `${SELECT_MSG} JOIN messages_fts f ON f.rowid = m.id WHERE ${where.join(" AND ")} ORDER BY f.rank LIMIT ?`;
    return openDb().prepare(sql).all(...args) as unknown as MessageRow[];
  };
  // an exact phrase ("chinh tri") is far more relevant than the words scattered anywhere
  const phrase = words.length > 1 ? run(`"${words.join(" ").replace(/"/g, "")}"*`, limit) : [];
  const seen = new Set(phrase.map((r) => r.id));
  const rest = run(toFtsQuery(q), limit).filter((r) => !seen.has(r.id));
  return [...phrase, ...rest].slice(0, limit);
}

export interface ChatSummaryRow {
  id: string;
  type: ChatType;
  name: string | null;
  member_count: number | null;
  last_ts: number;
  total: number;
  files: number;
  recent: number;
  pref: ChatPref;
}

export function listChats(opts: { query?: string; sinceTs?: number; limit?: number } = {}): ChatSummaryRow[] {
  const since = opts.sinceTs ?? Date.now() - 24 * 3600_000;
  const where = opts.query ? "WHERE lower(c.name) LIKE ?" : "";
  const args: (string | number)[] = [since];
  if (opts.query) args.push(`%${opts.query.toLowerCase()}%`);
  args.push(opts.limit ?? 50);
  return openDb()
    .prepare(
      `SELECT c.id, c.type, c.name, c.member_count, c.last_ts, c.pref,
              (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id) AS total,
              (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id AND m.kind IN ('file','image','video','voice')) AS files,
              (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id AND m.ts >= ?) AS recent
       FROM chats c ${where} ORDER BY c.last_ts DESC LIMIT ?`,
    )
    .all(...args) as unknown as ChatSummaryRow[];
}

export function findChat(ref: string): { id: string; type: ChatType; name: string | null } | null {
  const d = openDb();
  const byId = d.prepare("SELECT id, type, name FROM chats WHERE id = ?").get(ref) as { id: string; type: ChatType; name: string | null } | undefined;
  if (byId) return byId;
  const rows = d
    .prepare("SELECT id, type, name FROM chats WHERE lower(name) LIKE ? ORDER BY last_ts DESC")
    .all(`%${ref.toLowerCase()}%`) as unknown as { id: string; type: ChatType; name: string | null }[];
  return rows[0] ?? null;
}
