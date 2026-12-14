import { Zalo, ThreadType, type API, type Message } from "zca-js";
import { loadCreds } from "./creds.js";
import {
  insertMessage, isImageUrl, kvGet, kvSet, openDb, setChatAvatar, setFilePath, setPersonAvatar, upsertChat, upsertPerson, type NewMessage,
} from "./db.js";
import { downloadAttachment } from "./files.js";
import { toNewMessage } from "./ingest.js";

const log = (...a: unknown[]) => console.error("[zalo]", ...a);

/** One logged-in Zalo account: API handle, live listener, and the ingest pipeline into SQLite. */
export class ZaloSession {
  api!: API;
  selfId = "";
  selfName = "";
  connected = false;
  startedAt = 0;
  lastEventAt = 0;
  autoDownload = process.env.ZALO_MCP_AUTO_DOWNLOAD !== "0";
  private downloading = new Set<number>();

  async login(): Promise<void> {
    const creds = loadCreds();
    if (!creds) throw new Error("Chưa đăng nhập Zalo. Chạy `zalo-mcp login` rồi quét mã QR.");
    const zalo = new Zalo({ logging: false, selfListen: true });
    this.api = await zalo.login({
      imei: creds.imei,
      cookie: creds.cookie as never,
      userAgent: creds.userAgent,
      language: creds.language,
    });
    const raw = (await this.api.fetchAccountInfo()) as unknown as { profile?: Record<string, string> } & Record<string, string>;
    const p = raw.profile ?? raw;
    this.selfId = String(p.userId ?? "");
    this.selfName = String(p.displayName ?? p.zaloName ?? "");
    kvSet("self_id", this.selfId);
    kvSet("self_name", this.selfName);
    if (isImageUrl(p.avatar)) { kvSet("self_avatar", p.avatar); setPersonAvatar(this.selfId, this.selfName, p.avatar); }
  }

  private cipherReady = false;
  private stopped = false;
  private retryDelay = 3000;
  private retryTimer: NodeJS.Timeout | null = null;

  /**
   * Start the websocket listener and keep it alive: zca-js only retries some close codes,
   * so any other close (e.g. 1006 while the phone is asked to confirm a sync) is reconnected here.
   */
  private listening = false;

  startListener(): void {
    if (this.listening) return;
    this.listening = true;
    const l = this.api.listener;
    this.stopped = false;
    l.on("connected", () => { this.connected = true; this.startedAt = Date.now(); this.retryDelay = 3000; log("listener connected"); });
    l.on("cipher_key", () => { this.cipherReady = true; });
    l.on("disconnected", (code, reason) => { this.connected = false; this.cipherReady = false; log("disconnected", code, reason); });
    l.on("closed", (code, reason) => {
      this.connected = false;
      this.cipherReady = false;
      const kicked = code === 3003;
      log("closed", code, reason, kicked ? "(Zalo Web mở ở nơi khác đã chiếm kết nối)" : "");
      if (this.stopped) return;
      const wait = kicked ? Math.max(this.retryDelay, 60_000) : this.retryDelay;
      this.retryDelay = Math.min(this.retryDelay * 2, 300_000);
      this.retryTimer = setTimeout(() => this.openSocket(), wait);
    });
    l.on("error", (e) => log("listener error", e instanceof Error ? e.message : e));
    l.on("message", (m) => this.ingest(m));
    l.on("old_messages", (ms) => { for (const m of ms) this.ingest(m); });
    this.openSocket();
  }

  private openSocket(): void {
    try { this.api.listener.start({ retryOnClose: true }); } catch (e) {
      log("listener start:", e instanceof Error ? e.message : e);
    }
  }

  /** Resolve once the socket is connected and the cipher key arrived (needed for syncMessages). */
  async ensureReady(timeoutMs = 60_000): Promise<void> {
    const t0 = Date.now();
    while (!this.cipherReady) {
      if (Date.now() - t0 > timeoutMs) throw new Error("Không kết nối được tới Zalo (listener)");
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    try { this.api.listener.stop(); } catch { /* already stopped */ }
  }

  ingest(m: Message): number | null {
    try {
      this.lastEventAt = Date.now();
      const nm = toNewMessage(m);
      const rowId = insertMessage(nm);
      if (rowId !== null && this.autoDownload && nm.fileUrl && (nm.kind === "file" || nm.kind === "image")) {
        void this.fetchFile(rowId, nm);
      }
      return rowId;
    } catch (e) {
      log("ingest error", e instanceof Error ? e.message : e);
      return null;
    }
  }

  async fetchFile(rowId: number, nm: Pick<NewMessage, "chatId" | "ts" | "fileName" | "fileUrl" | "kind">): Promise<string | null> {
    if (!nm.fileUrl || this.downloading.has(rowId)) return null;
    this.downloading.add(rowId);
    try {
      const ctx = this.api.getContext();
      const dest = await downloadAttachment({
        url: nm.fileUrl, chatId: nm.chatId, rowId, ts: nm.ts, name: nm.fileName ?? null, kind: nm.kind,
        cookie: ctx.cookie.getCookieStringSync("https://chat.zalo.me"), userAgent: ctx.userAgent,
      });
      setFilePath(rowId, dest);
      return dest;
    } catch (e) {
      log(`download row ${rowId} failed:`, e instanceof Error ? e.message : e);
      return null;
    } finally {
      this.downloading.delete(rowId);
    }
  }

  /**
   * Refresh group names, friend names and their real pictures, so chats are readable ("Nhóm Kinh tế", not "7203…")
   * and the dashboard can show the photos people know from Zalo.
   */
  async refreshDirectory(): Promise<{ groups: number; friends: number; photos: number }> {
    let groups = 0;
    let friends = 0;
    const all = await this.api.getAllGroups();
    const ids = Object.keys(all.gridVerMap ?? {});
    for (let i = 0; i < ids.length; i += 40) {
      const info = await this.api.getGroupInfo(ids.slice(i, i + 40));
      for (const [id, g] of Object.entries(info.gridInfoMap ?? {})) {
        upsertChat(id, "group", { name: g.name, memberCount: g.totalMember });
        const mems = g.currentMems ?? [];
        for (const m of mems) setPersonAvatar(m.id, m.dName || m.zaloName, m.avatar);
        setChatAvatar(id, g.fullAvt || g.avt, mems.map((m) => m.avatar));
        groups++;
      }
    }
    try {
      for (const f of await this.api.getAllFriends()) {
        const name = f.displayName || f.zaloName;
        upsertPerson(f.userId, name);
        upsertChat(f.userId, "user", { name });
        setPersonAvatar(f.userId, name, f.avatar);
        setChatAvatar(f.userId, f.avatar);
        friends++;
      }
    } catch (e) {
      log("friends list failed:", e instanceof Error ? e.message : e);
    }
    let photos = 0;
    try { photos = await this.refreshSenderPhotos(); } catch (e) { log("sender photos failed:", e instanceof Error ? e.message : e); }
    kvSet("directory_at", String(Date.now()));
    return { groups, friends, photos };
  }

  /** Photos for people who wrote in the last 30 days but are neither friends nor in a group's first member page. */
  private async refreshSenderPhotos(): Promise<number> {
    const missing = (openDb().prepare(
      `SELECT DISTINCT m.sender_id AS id FROM messages m LEFT JOIN people p ON p.id = m.sender_id
       WHERE m.ts >= ? AND m.sender_id != '' AND p.avatar IS NULL LIMIT 600`,
    ).all(Date.now() - 30 * 86_400_000) as unknown as { id: string }[]).map((r) => r.id);
    let n = 0;
    for (let i = 0; i < missing.length; i += 50) {
      const r = await this.api.getGroupMembersInfo(missing.slice(i, i + 50));
      for (const [id, p] of Object.entries(r.profiles ?? {})) {
        const uid = id.replace(/_0$/, "");
        if (isImageUrl(p.avatar)) { setPersonAvatar(uid, p.displayName || p.zaloName, p.avatar); n++; }
      }
    }
    return n;
  }

  status() {
    const d = openDb();
    const n = (d.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;
    return {
      account: { id: this.selfId, name: this.selfName },
      listener: this.connected ? "connected" : "disconnected",
      connectedSince: this.startedAt ? new Date(this.startedAt).toISOString() : null,
      lastEvent: this.lastEventAt ? new Date(this.lastEventAt).toISOString() : null,
      storedMessages: n,
      directoryRefreshed: kvGet("directory_at") ? new Date(Number(kvGet("directory_at"))).toISOString() : null,
    };
  }
}

export { ThreadType };
