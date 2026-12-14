import { SyncDeviceStatus, ThreadType } from "zca-js";
import type { ZaloSession } from "./client.js";
import { insertMessage, kvGet, kvSet, upsertChat, upsertPerson, openDb } from "./db.js";
import { syncedToNewMessage } from "./ingest.js";

export interface SyncReport {
  from: number;
  to: number;
  chunks: number;
  messages: number;
  newMessages: number;
  conversations: number;
  failedChunks: string[];
  phoneStatus: string[];
}

const DAY = 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Resolve display names of senders we have no name for (non-friends in groups). */
export async function resolveUnknownNames(s: ZaloSession, limit = 300): Promise<number> {
  const rows = openDb()
    .prepare(
      `SELECT DISTINCT m.sender_id AS id FROM messages m
       LEFT JOIN people p ON p.id = m.sender_id
       WHERE p.id IS NULL AND m.sender_id != '' LIMIT ?`,
    )
    .all(limit) as { id: string }[];
  let n = 0;
  for (let i = 0; i < rows.length; i += 40) {
    const ids = rows.slice(i, i + 40).map((r) => r.id);
    try {
      const res = (await s.api.getUserInfo(ids)) as unknown as {
        changed_profiles?: Record<string, { displayName?: string; zaloName?: string }>;
      };
      for (const [id, p] of Object.entries(res.changed_profiles ?? {})) {
        const name = p.displayName || p.zaloName;
        if (name) { upsertPerson(id, name); n++; }
      }
    } catch { /* leave unnamed */ }
  }
  openDb().exec(`UPDATE chats SET name = (SELECT name FROM people WHERE people.id = chats.id) WHERE name IS NULL AND type = 'user'`);
  // back-fill sender_name on stored messages
  openDb().exec(
    `UPDATE messages SET sender_name = (SELECT name FROM people WHERE people.id = messages.sender_id)
     WHERE sender_name IS NULL AND sender_id IN (SELECT id FROM people)`,
  );
  return n;
}

/**
 * Pull history from the phone ("Đồng bộ tin nhắn" of Zalo Web). Needs the phone online; the first
 * request may need a tap on "Đồng ý" in the Zalo app. Works in windows so a failure late in one
 * window never loses the earlier ones.
 */
export async function syncFromPhone(
  s: ZaloSession,
  opts: { sinceMs?: number; windowDays?: number; onStatus?: (line: string) => void } = {},
): Promise<SyncReport> {
  const to = Date.now();
  const last = Number(kvGet("sync_to") ?? 0);
  const from = opts.sinceMs ?? (last ? last - 2 * 3600_000 : to - 7 * DAY);
  // One window = one tap on the phone, so keep the default wide; only very long ranges are split.
  const windowMs = (opts.windowDays ?? 14) * DAY;
  const say = opts.onStatus ?? (() => {});
  const report: SyncReport = { from, to, chunks: 0, messages: 0, newMessages: 0, conversations: 0, failedChunks: [], phoneStatus: [] };

  if (!s.connected) s.startListener();
  await s.ensureReady();

  const seenChats = new Set<string>();
  // newest window first, so the most useful data lands even if a later window fails
  for (let end = to; end > from; end -= windowMs) {
    const start = Math.max(from, end - windowMs);
    const label = `${new Date(start).toISOString().slice(0, 10)}→${new Date(end).toISOString().slice(0, 10)}`;
    let done = false;
    for (let attempt = 1; attempt <= 4 && !done; attempt++) {
      try {
        say(`đồng bộ ${label} (lần ${attempt})`);
        await s.ensureReady();
        const res = await s.api.syncMessages({
          from: start,
          batchTimeout: 120_000,
          confirmTimeout: 180_000,
          onProgress(p) {
            if (p.type === "device_status") {
              const st = SyncDeviceStatus[p.status];
              report.phoneStatus.push(st);
              if (p.status === SyncDeviceStatus.WaitingConfirm) say("Mở Zalo trên điện thoại và bấm Đồng ý để cho phép đồng bộ tin nhắn");
            }
          },
        });
        for (const c of res.conversations) {
          if (!c.threadId) continue;
          const type = c.type === ThreadType.Group ? "group" : "user";
          upsertChat(c.threadId, type, { lastTs: c.lastTs });
          seenChats.add(c.threadId);
          for (const m of c.messages) {
            if (m.ts > end) continue;
            report.messages++;
            const nm = syncedToNewMessage(c.threadId, type, m as never, s.selfId);
            const id = insertMessage(nm);
            if (id !== null) {
              report.newMessages++;
              if (s.autoDownload && nm.fileUrl && nm.kind === "file") void s.fetchFile(id, nm);
            }
          }
        }
        report.chunks++;
        done = true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/busy/i.test(msg) && attempt < 4) { say("điện thoại đang bận đồng bộ, chờ 30s"); await sleep(30_000); continue; }
        if (attempt >= 4 || /reject|declin|not confirm/i.test(msg)) { report.failedChunks.push(`${label}: ${msg}`); break; }
        await sleep(5_000);
      }
    }
  }
  report.conversations = seenChats.size;
  if (report.failedChunks.length === 0) kvSet("sync_to", String(to));
  try { await resolveUnknownNames(s); } catch { /* names are best-effort */ }
  return report;
}
