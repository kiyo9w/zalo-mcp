import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { FILES_DIR } from "./paths.js";

const MAX_BYTES = 200 * 1024 * 1024;

export function safeName(name: string): string {
  const base = basename(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return (base || "file").slice(0, 120);
}

/**
 * Download an attachment into FILES_DIR/<chatId>/<date>-<rowId>-<name>.
 * Zalo CDN links usually work anonymously; the session cookie is sent as a fallback for those that don't.
 */
export async function downloadAttachment(opts: {
  url: string;
  chatId: string;
  rowId: number;
  ts: number;
  name: string | null;
  kind: string;
  cookie?: string;
  userAgent?: string;
}): Promise<string> {
  const dir = join(FILES_DIR, safeName(opts.chatId));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const day = new Date(opts.ts).toISOString().slice(0, 10);

  const attempt = async (withCookie: boolean) => {
    const headers: Record<string, string> = {};
    if (opts.userAgent) headers["user-agent"] = opts.userAgent;
    if (withCookie && opts.cookie) headers.cookie = opts.cookie;
    return fetch(opts.url, { headers, redirect: "follow", signal: AbortSignal.timeout(120_000) });
  };

  let res = await attempt(false);
  if (!res.ok && opts.cookie) res = await attempt(true);
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);

  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new Error(`file too large (${len} bytes)`);

  let name = opts.name ? safeName(opts.name) : "";
  if (!name) {
    const ext = extname(new URL(opts.url).pathname) || (opts.kind === "image" ? ".jpg" : "");
    name = `${opts.kind}${ext}`;
  }
  const dest = join(dir, `${day}-${opts.rowId}-${name}`);
  const part = `${dest}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(part, { mode: 0o600 }));
    await rename(part, dest);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  return dest;
}
