import { openDb, type ChatType } from "./db.js";

export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();
}

export interface ChatRef { id: string; type: ChatType; name: string | null; last_ts: number }

/**
 * Resolve a chat from an id or a (possibly unaccented, partial) name.
 * Returns one chat when unambiguous, otherwise the candidates so the caller can ask.
 */
export function resolveChat(ref: string): { chat?: ChatRef; candidates: ChatRef[] } {
  const all = openDb().prepare("SELECT id, type, name, last_ts FROM chats").all() as unknown as ChatRef[];
  const byId = all.find((c) => c.id === ref.trim());
  if (byId) return { chat: byId, candidates: [byId] };
  const q = fold(ref);
  if (!q) return { candidates: [] };
  const scored = all
    .map((c) => {
      const n = fold(c.name ?? "");
      const score = n === q ? 3 : n.startsWith(q) ? 2 : n.includes(q) ? 1 : 0;
      return { c, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.c.last_ts - a.c.last_ts);
  if (!scored.length) return { candidates: [] };
  const top = scored[0];
  const same = scored.filter((x) => x.score === top.score);
  if (top.score === 3 && same.length === 1) return { chat: top.c, candidates: [top.c] };
  if (same.length === 1) return { chat: top.c, candidates: scored.slice(0, 8).map((x) => x.c) };
  return { candidates: scored.slice(0, 8).map((x) => x.c) };
}
