// The shared workspace between the person and Claude: topics, sourced briefs and file notes.
// Claude writes through MCP tools, the dashboard reads the same tables, so nothing has to be copied between them.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SELECT_MSG, kvGet, kvSet, openDb, type MessageRow } from "./db.js";
import { DATA_DIR } from "./paths.js";

const DAY = 86_400_000;

// ---------- interests: profile + topics ----------

const PROFILE_PATH = () => join(DATA_DIR, "profile.md");
export const DEFAULT_FOCUS =
  "Tin tức và phân tích về chính trị, kinh tế, thị trường; tài liệu và file có nội dung chiến lược, số liệu; việc cần quyết định cho công việc kinh doanh.";

// The profile is Claude's notes about the person, so the brief speaks to their work. Claude writes it while setting
// the tool up (zalo_save_profile) and keeps it current; the person only reads it on the page and corrects it.
export function getProfile(): string {
  return existsSync(PROFILE_PATH()) ? readFileSync(PROFILE_PATH(), "utf-8").trim() : "";
}
export type ProfileAuthor = "claude" | "user";
export function setProfile(text: string, by: ProfileAuthor = "user"): void {
  writeFileSync(PROFILE_PATH(), text.trim() + "\n", { mode: 0o600 });
  kvSet("profile_by", by);
  kvSet("profile_at", String(Date.now()));
}
export function profileMeta(): { by: ProfileAuthor | null; at: number | null } {
  const by = kvGet("profile_by");
  return { by: by === "claude" || by === "user" ? by : null, at: kvGet("profile_at") ? Number(kvGet("profile_at")) : null };
}

/** What Claude can see about the person in Zalo: the groups they spend time in and what they write themselves. */
export function profileMaterial(days = 60): {
  chats: { name: string | null; type: string; members: number | null; muted: boolean; msgs: number; mine: number }[];
  mine: { chat: string | null; ts: number; text: string }[];
} {
  const d = openDb(), since = Date.now() - days * DAY;
  const chats = d.prepare(
    `SELECT c.name, c.type, c.member_count AS members, c.pref = 'mute' AS muted, COUNT(m.id) AS msgs, SUM(m.is_self) AS mine
     FROM chats c JOIN messages m ON m.chat_id = c.id AND m.ts >= ?
     GROUP BY c.id ORDER BY mine DESC, msgs DESC LIMIT 30`,
  ).all(since) as unknown as { name: string | null; type: string; members: number | null; muted: number | null; msgs: number; mine: number | null }[];
  const mine = d.prepare(
    `SELECT c.name AS chat, m.ts, m.text FROM messages m JOIN chats c ON c.id = m.chat_id
     WHERE m.is_self = 1 AND m.kind = 'text' AND length(m.text) >= 12 AND m.ts >= ? ORDER BY m.ts DESC LIMIT 40`,
  ).all(since) as unknown as { chat: string | null; ts: number; text: string }[];
  return { chats: chats.map((c) => ({ ...c, muted: !!c.muted, mine: c.mine ?? 0 })), mine };
}

export interface Topic { id: number; name: string; keywords: string[] }

const SEED_TOPICS: { name: string; keywords: string[] }[] = [
  { name: "Chính sách & pháp luật", keywords: ["nghị quyết", "nghị định", "thông tư", "quốc hội", "chính phủ", "bộ chính trị", "thủ tướng", "tổng bí thư", "chính sách"] },
  { name: "Lãi suất & tiền tệ", keywords: ["lãi suất", "tỷ giá", "lạm phát", "tín dụng", "trái phiếu", "ngân hàng nhà nước", "fed"] },
  { name: "Chứng khoán", keywords: ["vnindex", "vn index", "vn30", "cổ phiếu", "thanh khoản", "khối ngoại", "margin"] },
  { name: "Bất động sản", keywords: ["bất động sản", "bđs", "đất nền", "chung cư", "giá nhà"] },
  { name: "Thế giới & thương mại", keywords: ["thuế quan", "xuất khẩu", "nhập khẩu", "trump", "trung quốc", "địa chính trị", "chiến tranh thương mại"] },
];

export function listTopics(): Topic[] {
  const d = openDb();
  if (kvGet("topics_seeded") === null) {
    const n = (d.prepare("SELECT COUNT(*) AS n FROM topics").get() as { n: number }).n;
    if (n === 0) SEED_TOPICS.forEach((t, i) => d.prepare("INSERT INTO topics (name, keywords, pos) VALUES (?, ?, ?)").run(t.name, JSON.stringify(t.keywords), i));
    kvSet("topics_seeded", "1");
  }
  return (d.prepare("SELECT id, name, keywords FROM topics ORDER BY pos, id").all() as unknown as { id: number; name: string; keywords: string }[]).map((r) => ({
    id: r.id, name: r.name, keywords: JSON.parse(r.keywords) as string[],
  }));
}

const cleanKeywords = (k: string[]) => [...new Set(k.map((x) => x.trim()).filter(Boolean))].slice(0, 40);

export function replaceTopics(list: { name: string; keywords: string[] }[]): Topic[] {
  const d = openDb();
  listTopics(); // make sure seeding has happened, so it never re-seeds over a replacement
  d.exec("BEGIN");
  try {
    d.exec("DELETE FROM topics");
    list.slice(0, 12).forEach((t, i) => d.prepare("INSERT INTO topics (name, keywords, pos) VALUES (?, ?, ?)").run(t.name.trim(), JSON.stringify(cleanKeywords(t.keywords)), i));
    d.exec("COMMIT");
  } catch (e) { d.exec("ROLLBACK"); throw e; }
  return listTopics();
}

export function saveTopic(t: { id?: number; name: string; keywords: string[] }): Topic {
  const d = openDb();
  listTopics();
  const kw = JSON.stringify(cleanKeywords(t.keywords));
  if (t.id) d.prepare("UPDATE topics SET name = ?, keywords = ? WHERE id = ?").run(t.name.trim(), kw, t.id);
  else {
    const pos = (d.prepare("SELECT COALESCE(MAX(pos),-1)+1 AS p FROM topics").get() as { p: number }).p;
    d.prepare("INSERT INTO topics (name, keywords, pos) VALUES (?, ?, ?)").run(t.name.trim(), kw, pos);
  }
  return listTopics().find((x) => (t.id ? x.id === t.id : x.name === t.name.trim()))!;
}

export function deleteTopic(id: number): void {
  openDb().prepare("DELETE FROM topics WHERE id = ?").run(id);
}

/** FTS expression for a topic: any keyword as an exact word or phrase, in message text or file name. */
export function topicFts(keywords: string[]): string | null {
  const terms = keywords
    .map((k) => k.normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean))
    .filter((w) => w.length)
    .map((w) => `"${w.join(" ").replace(/"/g, "")}"`);
  return terms.length ? `{text file_name} : (${terms.join(" OR ")})` : null;
}

export function topicMessages(
  t: Topic,
  o: { sinceTs?: number; untilTs?: number; chatId?: string; includeMuted?: boolean; limit?: number; order?: "asc" | "desc" } = {},
): MessageRow[] {
  const q = topicFts(t.keywords);
  if (!q) return [];
  const where = ["messages_fts MATCH ?", "m.kind != 'sticker'"];
  const args: (string | number)[] = [q];
  if (o.sinceTs) { where.push("m.ts >= ?"); args.push(o.sinceTs); }
  if (o.untilTs) { where.push("m.ts <= ?"); args.push(o.untilTs); }
  if (o.chatId) { where.push("m.chat_id = ?"); args.push(o.chatId); }
  if (!o.includeMuted) where.push("COALESCE(c.pref,'') != 'mute'");
  const order = o.order === "asc" ? "ASC" : "DESC";
  args.push(o.limit ?? 100);
  return openDb()
    .prepare(`${SELECT_MSG} JOIN messages_fts f ON f.rowid = m.id WHERE ${where.join(" AND ")} ORDER BY m.ts ${order}, m.id ${order} LIMIT ?`)
    .all(...args) as unknown as MessageRow[];
}

export interface TopicStat extends Topic {
  msgs24h: number; msgs7d: number; chats7d: number; files7d: number;
  days: number[];            // messages per local day, oldest first, last = today
  hot: number | null;        // today's rate vs the previous days, when clearly higher
}

export function topicStats(): TopicStat[] {
  const now = Date.now();
  const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
  const t0 = startToday.getTime();
  return listTopics().map((t) => {
    const q = topicFts(t.keywords);
    const days = new Array(7).fill(0) as number[];
    const chats = new Set<string>();
    let m24 = 0, m7 = 0, files = 0, prev = 0;
    if (q) {
      const rows = openDb()
        .prepare(
          `SELECT m.ts, m.chat_id AS chatId, m.kind FROM messages m JOIN chats c ON c.id = m.chat_id JOIN messages_fts f ON f.rowid = m.id
           WHERE messages_fts MATCH ? AND m.ts >= ? AND m.kind != 'sticker' AND COALESCE(c.pref,'') != 'mute'`,
        )
        .all(q, now - 7 * DAY) as unknown as { ts: number; chatId: string; kind: string }[];
      for (const r of rows) {
        m7++; chats.add(r.chatId);
        if (r.kind === "file") files++;
        if (r.ts >= now - DAY) m24++; else prev++;
        const idx = 6 - (r.ts >= t0 ? 0 : Math.ceil((t0 - r.ts) / DAY));
        if (idx >= 0) days[idx]++;
      }
    }
    const ratio = m24 / Math.max(prev / 6, 1);
    return { ...t, msgs24h: m24, msgs7d: m7, chats7d: chats.size, files7d: files, days, hot: m24 >= 4 && ratio >= 1.8 ? Math.round(ratio * 10) / 10 : null };
  });
}

// ---------- sources (chats) with signal ----------

export interface SourceStat {
  id: string; name: string | null; type: string; memberCount: number | null; pref: string | null;
  lastTs: number; msgs7d: number; matched7d: number; files30d: number;
}

export function sourceStats(): SourceStat[] {
  const d = openDb();
  const now = Date.now();
  const rows = d
    .prepare(
      `SELECT c.id, c.name, c.type, c.member_count AS memberCount, c.pref, c.last_ts AS lastTs,
        (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id AND m.ts >= ? AND m.kind != 'sticker') AS msgs7d,
        (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id AND m.kind = 'file' AND m.ts >= ?) AS files30d
       FROM chats c WHERE EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id)`,
    )
    .all(now - 7 * DAY, now - 30 * DAY) as unknown as Omit<SourceStat, "matched7d">[];
  const matched = new Map<string, Set<number>>();
  for (const t of listTopics()) {
    const q = topicFts(t.keywords);
    if (!q) continue;
    const hits = d
      .prepare(`SELECT m.id, m.chat_id AS chatId FROM messages m JOIN messages_fts f ON f.rowid = m.id WHERE messages_fts MATCH ? AND m.ts >= ? AND m.kind != 'sticker'`)
      .all(q, now - 7 * DAY) as unknown as { id: number; chatId: string }[];
    for (const h of hits) (matched.get(h.chatId) ?? matched.set(h.chatId, new Set()).get(h.chatId)!).add(h.id);
  }
  return rows.map((r) => ({ ...r, matched7d: matched.get(r.id)?.size ?? 0 }));
}

// ---------- refs: message ids Claude cites as evidence ----------

export interface RefInfo { id: number; chatId: string; chat: string | null; who: string; ts: number; kind: string; snippet: string; fileName: string | null }

export function resolveRefs(ids: number[]): Map<number, RefInfo> {
  const out = new Map<number, RefInfo>();
  const uniq = [...new Set(ids)].filter((n) => Number.isInteger(n) && n > 0);
  if (!uniq.length) return out;
  const rows = openDb().prepare(`${SELECT_MSG} WHERE m.id IN (${uniq.map(() => "?").join(",")})`).all(...uniq) as unknown as MessageRow[];
  for (const m of rows) {
    const label = m.kind === "file" ? `[File] ${m.file_name ?? ""}` : m.kind === "image" ? "[Hình ảnh]" : m.kind === "video" ? "[Video]" : m.kind === "voice" ? "[Tin nhắn thoại]" : m.text;
    out.set(m.id, {
      id: m.id, chatId: m.chat_id, chat: m.chat_name, who: m.is_self ? "Tôi" : m.sender_name ?? m.sender_id, ts: m.ts, kind: m.kind,
      snippet: label.replace(/\s+/g, " ").slice(0, 180), fileName: m.file_name,
    });
  }
  return out;
}

function validRefs(refs: number[] | undefined): { ok: number[]; bad: number[] } {
  const want = [...new Set(refs ?? [])];
  const have = resolveRefs(want);
  return { ok: want.filter((r) => have.has(r)), bad: want.filter((r) => !have.has(r)) };
}

// ---------- briefs ----------

export interface Point { text: string; refs: number[] }
export interface BriefPayload {
  headline: string;
  needs_you: Point[];
  topics: { name: string; headline: string; points: Point[] }[];
  files: { id: number; note: string }[];
}

export function saveBrief(input: BriefPayload): { id: number; badRefs: number[]; unsourced: number } {
  const bad: number[] = [];
  let unsourced = 0;
  const fixPoint = (p: Point): Point => {
    const v = validRefs(p.refs);
    bad.push(...v.bad);
    if (!v.ok.length) unsourced++;
    return { text: p.text.trim(), refs: v.ok };
  };
  const payload: BriefPayload = {
    headline: input.headline.trim(),
    needs_you: (input.needs_you ?? []).map(fixPoint),
    topics: input.topics.map((t) => ({ name: t.name.trim(), headline: t.headline.trim(), points: t.points.map(fixPoint) })),
    files: [],
  };
  const d = openDb();
  const fileIds = resolveRefs((input.files ?? []).map((f) => f.id));
  for (const f of input.files ?? []) {
    if (!fileIds.has(f.id) || fileIds.get(f.id)!.kind !== "file") { bad.push(f.id); continue; }
    payload.files.push({ id: f.id, note: f.note.trim() });
  }
  if (payload.files.length) saveFileNotes(payload.files.map((f) => ({ id: f.id, note: f.note })));
  const maxId = (d.prepare("SELECT COALESCE(MAX(id),0) AS m FROM messages").get() as { m: number }).m;
  const r = d.prepare("INSERT INTO briefs (created_at, until_id, payload) VALUES (?, ?, ?)").run(Date.now(), maxId, JSON.stringify(payload));
  return { id: Number(r.lastInsertRowid), badRefs: [...new Set(bad)], unsourced };
}

export interface BriefRow { id: number; createdAt: number; untilId: number; payload: BriefPayload }

export function listBriefs(limit = 1): BriefRow[] {
  return (openDb().prepare("SELECT id, created_at AS createdAt, until_id AS untilId, payload FROM briefs ORDER BY id DESC LIMIT ?").all(limit) as unknown as {
    id: number; createdAt: number; untilId: number; payload: string;
  }[]).map((r) => ({ id: r.id, createdAt: r.createdAt, untilId: r.untilId, payload: JSON.parse(r.payload) as BriefPayload }));
}

/** What arrived after the latest brief, ignoring muted chats and own messages. */
export function freshness(untilId: number): { msgs: number; files: number; chats: number } {
  const r = openDb()
    .prepare(
      `SELECT COUNT(*) AS msgs, COALESCE(SUM(m.kind = 'file'),0) AS files, COUNT(DISTINCT m.chat_id) AS chats
       FROM messages m JOIN chats c ON c.id = m.chat_id
       WHERE m.id > ? AND m.is_self = 0 AND COALESCE(c.pref,'') != 'mute' AND m.kind != 'sticker' AND NOT (m.kind = 'other' AND m.text = '')`,
    )
    .get(untilId) as { msgs: number; files: number; chats: number };
  return r;
}

// ---------- file notes ----------

export function saveFileNotes(list: { id: number; note: string; topic?: string | null }[]): number {
  const d = openDb();
  const have = resolveRefs(list.map((f) => f.id));
  let n = 0;
  for (const f of list) {
    if (have.get(f.id)?.kind !== "file") continue;
    d.prepare(
      "INSERT INTO file_notes (message_id, note, topic, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message_id) DO UPDATE SET note = excluded.note, topic = COALESCE(excluded.topic, topic), created_at = excluded.created_at",
    ).run(f.id, f.note.trim(), f.topic ?? null, Date.now());
    n++;
  }
  return n;
}

export function fileNotes(): Map<number, { note: string; topic: string | null }> {
  const rows = openDb().prepare("SELECT message_id AS id, note, topic FROM file_notes").all() as unknown as { id: number; note: string; topic: string | null }[];
  return new Map(rows.map((r) => [r.id, { note: r.note, topic: r.topic }]));
}
