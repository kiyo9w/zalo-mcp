import { ZaloSession } from "./client.js";
import { loadCreds } from "./creds.js";
import { kvGet } from "./db.js";
import { readCollector, type CollectorInfo } from "./collector.js";
import { syncFromPhone, type SyncReport } from "./sync.js";

const log = (...a: unknown[]) => console.error("[zalo-mcp]", ...a);
const SIX_HOURS = 6 * 3600_000;

export interface Runtime {
  session: ZaloSession | null;
  /** "collector" holds the live Zalo connection; "reader" only reads the shared database */
  mode: "collector" | "reader";
  collector: CollectorInfo | null;
  dashboardUrl: string | null;
  onLoggedIn: () => Promise<void>;
  syncState: { running: boolean; startedAt: number; lastReport: SyncReport | null; lastError: string | null; hint: string };
}

export function createRuntime(): Runtime {
  return {
    session: null,
    mode: "collector",
    collector: null,
    dashboardUrl: null,
    onLoggedIn: async () => {},
    syncState: { running: false, startedAt: 0, lastReport: null, lastError: null, hint: "" },
  };
}

/** Log in with saved credentials; only the collector opens the live listener. */
export async function bootSession(rt: Runtime): Promise<void> {
  if (!loadCreds()) return;
  const s = new ZaloSession();
  await s.login();
  rt.session = s;
  if (rt.mode !== "collector") return;
  s.startListener();
  const refresh = () =>
    s.refreshDirectory().then((r) => log(`directory: ${r.groups} nhóm, ${r.friends} bạn`)).catch((e) => log("directory failed", e?.message ?? e));
  if (Date.now() - Number(kvGet("directory_at") ?? 0) > 5 * 60_000) void refresh();
  setInterval(refresh, SIX_HOURS).unref();
}

/** Start a phone sync in the background (collector) or ask the collector to do it (reader). */
export async function startSync(rt: Runtime, days: number): Promise<string> {
  if (rt.mode === "reader") {
    const c = rt.collector ?? readCollector();
    if (!c) return "Không có tiến trình thu tin nào đang chạy.";
    const r = await fetch(`http://127.0.0.1:${c.port}/api/sync`, {
      method: "POST", headers: { "x-zalo-mcp": "1", "content-type": "application/json" }, body: JSON.stringify({ days }),
    });
    return ((await r.json()) as { message: string }).message;
  }
  const s = rt.session;
  if (!s) return "Chưa đăng nhập Zalo.";
  if (rt.syncState.running) return `Đang đồng bộ rồi. ${rt.syncState.hint}`;
  rt.syncState = { running: true, startedAt: Date.now(), lastReport: null, lastError: null, hint: "Chờ bấm Đồng ý trên điện thoại." };
  void syncFromPhone(s, { sinceMs: Date.now() - days * 86_400_000, onStatus: (l) => { rt.syncState.hint = l; } })
    .then((rep) => {
      rt.syncState = { running: false, startedAt: rt.syncState.startedAt, lastReport: rep, lastError: rep.failedChunks.length ? rep.failedChunks.join("; ") : null, hint: "" };
    })
    .catch((e) => {
      rt.syncState = { running: false, startedAt: rt.syncState.startedAt, lastReport: null, lastError: e instanceof Error ? e.message : String(e), hint: "" };
    });
  return `Bắt đầu đồng bộ ${days} ngày. Hãy mở app Zalo trên điện thoại và bấm Đồng ý nếu được hỏi (giữ màn hình sáng).`;
}
