import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { CREDS_PATH, ensureDirs } from "./paths.js";

export type Creds = { imei: string; cookie: unknown; userAgent: string; language?: string };

export function loadCreds(): Creds | null {
  if (!existsSync(CREDS_PATH)) return null;
  try {
    return JSON.parse(readFileSync(CREDS_PATH, "utf-8")) as Creds;
  } catch {
    return null;
  }
}

export function saveCreds(c: Creds): void {
  ensureDirs();
  writeFileSync(CREDS_PATH, JSON.stringify(c, null, 2), { mode: 0o600 });
  try {
    chmodSync(CREDS_PATH, 0o600);
  } catch {
    /* Windows */
  }
}

export function deleteCreds(): void {
  if (existsSync(CREDS_PATH)) unlinkSync(CREDS_PATH);
}
