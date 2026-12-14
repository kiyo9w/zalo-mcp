import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

/** All state (credentials, SQLite DB, downloaded files) lives under one folder. */
export const DATA_DIR = process.env.ZALO_MCP_HOME ?? join(homedir(), ".zalo-mcp");
export const CREDS_PATH = join(DATA_DIR, "credentials.json");
export const DB_PATH = join(DATA_DIR, "zalo.db");
export const FILES_DIR = join(DATA_DIR, "files");
export const QR_PATH = join(DATA_DIR, "login-qr.png");

export function ensureDirs(): void {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  mkdirSync(FILES_DIR, { recursive: true, mode: 0o700 });
}
