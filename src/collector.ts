import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, ensureDirs } from "./paths.js";

export interface CollectorInfo { pid: number; port: number; startedAt: number }

const LOCK = join(DATA_DIR, "collector.json");

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** The running collector (the one process allowed to hold the Zalo live connection), if any. */
export function readCollector(): CollectorInfo | null {
  if (!existsSync(LOCK)) return null;
  try {
    const c = JSON.parse(readFileSync(LOCK, "utf-8")) as CollectorInfo;
    if (c.pid === process.pid) return c;
    return alive(c.pid) ? c : null;
  } catch {
    return null;
  }
}

export async function collectorResponds(c: CollectorInfo): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${c.port}/api/ping`, { signal: AbortSignal.timeout(1000) });
    return ((await r.json()) as { pid?: number }).pid === c.pid;
  } catch {
    return false;
  }
}

/** Try to become the collector. Returns false when a live one already exists. */
export async function claimCollector(port: number): Promise<boolean> {
  ensureDirs();
  const existing = readCollector();
  if (existing && existing.pid !== process.pid && (await collectorResponds(existing))) return false;
  writeFileSync(LOCK, JSON.stringify({ pid: process.pid, port, startedAt: Date.now() } satisfies CollectorInfo), { mode: 0o600 });
  return true;
}

export function releaseCollector(): void {
  try {
    const c = JSON.parse(readFileSync(LOCK, "utf-8")) as CollectorInfo;
    if (c.pid === process.pid) unlinkSync(LOCK);
  } catch { /* already gone */ }
}
