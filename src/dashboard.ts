import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveChat } from "./chats.js";
import { SELECT_MSG, chatImage, getMessage, getMessages, isImageUrl, kvGet, openDb, personAvatar, searchMessages, setChatPref, type ChatPref, type MessageRow } from "./db.js";
import { deleteTopic, fileNotes, freshness, getProfile, listBriefs, listTopics, profileMeta, resolveRefs, saveTopic, setProfile, sourceStats, topicMessages, topicStats } from "./workspace.js";
import { FILES_DIR } from "./paths.js";
import { startSync, type Runtime } from "./runtime.js";

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "web");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8", ".json": "application/json",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const json = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

/** File size in bytes, when Zalo reported one (stored inside the raw attachment params). */
function fileSize(raw: string | null | undefined): number | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as { attach?: { params?: string }; content?: { params?: string } };
    const params = r.attach?.params ?? r.content?.params;
    const n = Number(JSON.parse(params ?? "{}").fileSize);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Preview picture Zalo attached to a shared link (live messages keep it in content, phone-synced ones in attach). */
function linkThumb(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as { content?: { thumb?: string }; attach?: { thumb?: string } };
    const t = r.content?.thumb ?? r.attach?.thumb;
    return isImageUrl(t) ? t : null;
  } catch {
    return null;
  }
}

const whoAvatar = (r: MessageRow) => (r.is_self ? kvGet("self_avatar") : null) ?? personAvatar(r.sender_id);

function msgJson(r: MessageRow) {
  return {
    id: r.id, chatId: r.chat_id, chat: r.chat_name, ts: r.ts, who: r.is_self ? "Tôi" : r.sender_name ?? r.sender_id,
    whoId: r.sender_id, self: !!r.is_self, kind: r.kind, text: r.text, fileName: r.file_name,
    size: r.kind === "file" ? fileSize(r.raw) : null, hasFile: !!(r.file_path || r.file_url),
    chatImg: chatImage(r.chat_id), whoImg: whoAvatar(r), thumb: r.kind === "link" ? linkThumb(r.raw) : null,
  };
}

function status(rt: Runtime) {
  const cov = openDb().prepare("SELECT MIN(ts) AS a, MAX(ts) AS b, COUNT(*) AS n FROM messages").get() as { a: number | null; b: number | null; n: number };
  const chats = (openDb().prepare("SELECT COUNT(*) AS n FROM chats WHERE EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = chats.id)").get() as { n: number }).n;
  const s = rt.session;
  const ss = rt.syncState;
  return {
    account: s ? s.selfName : null,
    listener: s?.connected ?? false,
    mode: rt.mode,
    coverage: { ...cov, chats },
    lastSyncAt: kvGet("sync_to") ? Number(kvGet("sync_to")) : null,
    syncState: { running: ss.running, hint: ss.hint, error: ss.lastError, report: ss.lastReport && { newMessages: ss.lastReport.newMessages, conversations: ss.lastReport.conversations } },
    profile: getProfile(),
    profileMeta: profileMeta(),
    selfAvatar: kvGet("self_avatar"),
  };
}

const refIds = (pts: { refs: number[] }[]) => pts.flatMap((p) => p.refs);

function briefPayload() {
  const b = listBriefs(1)[0];
  const stats = topicStats();
  const profile = getProfile();
  if (!b) return { brief: null, refs: {}, fresh: freshness(0), stats, profile };
  const p = b.payload;
  const refs = resolveRefs([...refIds(p.needs_you), ...p.topics.flatMap((t) => refIds(t.points))]);
  const files = p.files.flatMap((f) => {
    const m = getMessage(f.id);
    return m ? [{ ...msgJson(m), note: f.note }] : [];
  });
  const brief = {
    id: b.id, at: b.createdAt, headline: p.headline,
    needsYou: p.needs_you,
    topics: p.topics.map((t) => ({ ...t, stat: stats.find((x) => x.name === t.name) ?? null })),
    files,
  };
  const refsOut = Object.fromEntries([...refs].map(([id, r]) => [id, { ...r, chatImg: chatImage(r.chatId) }]));
  return { brief, refs: refsOut, fresh: freshness(b.untilId), stats, profile };
}

const olderSql = `${SELECT_MSG} WHERE m.chat_id = ? AND (m.ts < ? OR (m.ts = ? AND m.id < ?)) ORDER BY m.ts DESC, m.id DESC LIMIT ?`;
const newerSql = `${SELECT_MSG} WHERE m.chat_id = ? AND (m.ts > ? OR (m.ts = ? AND m.id > ?)) ORDER BY m.ts ASC, m.id ASC LIMIT ?`;

/** Messages around one message, so a cited source is read in its conversation. */
function contextPayload(id: number, radius: number) {
  const m = getMessage(id);
  if (!m) return null;
  const d = openDb();
  const older = (d.prepare(olderSql).all(m.chat_id, m.ts, m.ts, m.id, radius + 1) as unknown as MessageRow[]);
  const newer = (d.prepare(newerSql).all(m.chat_id, m.ts, m.ts, m.id, radius + 1) as unknown as MessageRow[]);
  const row = d.prepare("SELECT member_count AS memberCount, pref, type FROM chats WHERE id = ?").get(m.chat_id) as { memberCount: number | null; pref: ChatPref; type: string };
  return {
    chat: { id: m.chat_id, name: m.chat_name, type: row.type, memberCount: row.memberCount, pref: row.pref, img: chatImage(m.chat_id) },
    target: m.id,
    messages: [...older.slice(0, radius).reverse(), m, ...newer.slice(0, radius)].map(msgJson),
    hasOlder: older.length > radius,
    hasNewer: newer.length > radius,
  };
}

function chatPage(chatId: string, dir: "older" | "newer" | "latest", ts: number, mid: number, limit: number) {
  const d = openDb();
  let rows: MessageRow[];
  if (dir === "latest") rows = (d.prepare(`${SELECT_MSG} WHERE m.chat_id = ? ORDER BY m.ts DESC, m.id DESC LIMIT ?`).all(chatId, limit + 1) as unknown as MessageRow[]);
  else rows = d.prepare(dir === "older" ? olderSql : newerSql).all(chatId, ts, ts, mid, limit + 1) as unknown as MessageRow[];
  const more = rows.length > limit;
  rows = rows.slice(0, limit);
  if (dir !== "newer") rows.reverse();
  return { messages: rows.map(msgJson), more };
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try { return JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { return {}; }
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function startDashboard(rt: Runtime, port: number): Promise<Server> {
  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host ?? "";
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) { res.writeHead(403).end("forbidden"); return; }
      const url = new URL(req.url ?? "/", `http://${host}`);
      const path = url.pathname;
      const q = url.searchParams;

      if (req.method === "POST" && req.headers["x-zalo-mcp"] !== "1") { res.writeHead(403).end("missing header"); return; }

      if (path === "/api/ping") return json(res, { pid: process.pid });
      if (path === "/" || path === "/index.html") {
        res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" });
        res.end(readFileSync(join(WEB_DIR, "index.html")));
        return;
      }
      if (path.startsWith("/fonts/")) {
        const name = path.slice(7);
        if (!/^[a-z0-9-]+\.woff2$/.test(name) || !existsSync(join(WEB_DIR, "fonts", name))) { res.writeHead(404).end("not found"); return; }
        res.writeHead(200, { "content-type": MIME[".woff2"], "cache-control": "public, max-age=31536000, immutable" });
        createReadStream(join(WEB_DIR, "fonts", name)).pipe(res);
        return;
      }
      if (path === "/api/status") return json(res, status(rt));
      if (path === "/api/brief") return json(res, briefPayload());
      if (path === "/api/pulse") {
        const r = openDb().prepare(
          "SELECT (SELECT COALESCE(MAX(id),0) FROM briefs) AS brief, (SELECT COALESCE(MAX(id),0) FROM messages) AS msg, (SELECT COUNT(*) FROM file_notes) AS fnotes",
        ).get();
        return json(res, { ...r, profile: kvGet("profile_at") ?? "" });
      }

      if (path === "/api/topics") return json(res, { topics: topicStats() });
      if (path === "/api/topic" && req.method === "POST") {
        const b = await readBody(req);
        if (b.remove) { deleteTopic(num(b.id)); return json(res, { ok: true }); }
        const name = String(b.name ?? "").trim();
        const keywords = Array.isArray(b.keywords) ? b.keywords.map(String) : String(b.keywords ?? "").split(/[,\n]/);
        if (!name || !keywords.some((k) => k.trim())) return json(res, { error: "Cần tên và ít nhất một từ khóa" }, 400);
        try { return json(res, { topic: saveTopic({ id: b.id ? num(b.id) : undefined, name, keywords }) }); }
        catch { return json(res, { error: "Tên chủ đề đã có" }, 409); }
      }
      if (path === "/api/topic") {
        const t = listTopics().find((x) => x.id === num(q.get("id")));
        if (!t) return json(res, { error: "not found" }, 404);
        const limit = Math.min(num(q.get("limit")) || 60, 200);
        const before = num(q.get("before")) || undefined;
        const chatId = q.get("chat") || undefined;
        const rows = topicMessages(t, { untilTs: before ? before - 1 : undefined, chatId, limit: limit + 1, order: "desc" });
        const week = topicMessages(t, { sinceTs: Date.now() - 7 * 86_400_000, limit: 3000 });
        const per = new Map<string, { id: string; name: string | null; n: number }>();
        for (const m of week) (per.get(m.chat_id) ?? per.set(m.chat_id, { id: m.chat_id, name: m.chat_name, n: 0 }).get(m.chat_id)!).n++;
        return json(res, {
          topic: { ...t, stat: topicStats().find((x) => x.id === t.id) },
          messages: rows.slice(0, limit).map(msgJson), more: rows.length > limit,
          chats: [...per.values()].sort((a, b) => b.n - a.n).slice(0, 12).map((c) => ({ ...c, img: chatImage(c.id) })),
        });
      }

      if (path === "/api/files") {
        const days = Number(q.get("days") ?? 60);
        const notes = fileNotes();
        const muted = new Set((openDb().prepare("SELECT id FROM chats WHERE pref = 'mute'").all() as unknown as { id: string }[]).map((c) => c.id));
        const files = getMessages({ sinceTs: Date.now() - days * 86_400_000, kinds: ["file"], limit: 400, order: "desc" }).map((m) => ({
          ...msgJson(m), note: notes.get(m.id)?.note ?? null, muted: muted.has(m.chat_id),
        }));
        return json(res, { files });
      }

      if (path === "/api/profile" && req.method === "POST") { setProfile(String((await readBody(req)).text ?? "").slice(0, 2000), "user"); return json(res, { ok: true }); }

      if (path === "/api/sources") return json(res, { sources: sourceStats().map((c) => ({ ...c, img: chatImage(c.id) })) });
      if (path === "/api/chat-pref" && req.method === "POST") {
        const b = await readBody(req);
        const pref = b.pref === "watch" || b.pref === "mute" ? (b.pref as ChatPref) : null;
        const r = resolveChat(String(b.id ?? ""));
        if (!r.chat) return json(res, { error: "not found" }, 404);
        setChatPref(r.chat.id, pref);
        return json(res, { ok: true });
      }

      if (path === "/api/context") {
        const p = contextPayload(num(q.get("id")), Math.min(num(q.get("radius")) || 12, 40));
        return p ? json(res, p) : json(res, { error: "not found" }, 404);
      }
      if (path === "/api/chat-msgs") {
        const r = resolveChat(q.get("id") ?? "");
        if (!r.chat) return json(res, { error: "not found" }, 404);
        const dir = q.get("dir") === "older" ? "older" : q.get("dir") === "newer" ? "newer" : "latest";
        const info = openDb().prepare("SELECT member_count AS memberCount, pref FROM chats WHERE id = ?").get(r.chat.id) as { memberCount: number | null; pref: ChatPref };
        return json(res, { chat: { id: r.chat.id, name: r.chat.name, type: r.chat.type, ...info, img: chatImage(r.chat.id) }, ...chatPage(r.chat.id, dir, num(q.get("ts")), num(q.get("mid")), Math.min(num(q.get("limit")) || 40, 100)) });
      }
      if (path === "/api/search") return json(res, { messages: searchMessages(q.get("q") ?? "", { limit: 40 }).map(msgJson) });

      if (path === "/api/sync" && req.method === "POST") {
        const body = await readBody(req);
        return json(res, { message: await startSync(rt, Math.min(Math.max(Number(body.days ?? 7), 1), 90)) });
      }

      if (path.startsWith("/file/")) {
        const m = getMessage(Number(path.slice(6)));
        if (!m) { res.writeHead(404).end("not found"); return; }
        let p = m.file_path;
        if ((!p || !existsSync(p)) && m.file_url && rt.session) {
          p = await rt.session.fetchFile(m.id, { chatId: m.chat_id, ts: m.ts, fileName: m.file_name, fileUrl: m.file_url, kind: m.kind });
        }
        if (!p || !existsSync(p) || !p.startsWith(FILES_DIR + sep)) { res.writeHead(404).end("file unavailable"); return; }
        const name = m.file_name ?? p.split(sep).pop()!;
        res.writeHead(200, {
          "content-type": MIME[extname(p).toLowerCase()] ?? "application/octet-stream",
          "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
          "x-content-type-options": "nosniff",
          "cache-control": "private, max-age=3600",
        });
        createReadStream(p).pipe(res);
        return;
      }
      res.writeHead(404).end("not found");
    } catch (e) {
      json(res, { error: e instanceof Error ? e.message : String(e) }, 500);
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
