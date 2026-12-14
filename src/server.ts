import { INSTRUCTIONS, PLAYBOOKS } from "./playbook.js";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { claimCollector, readCollector, releaseCollector, collectorResponds } from "./collector.js";
import { startDashboard } from "./dashboard.js";
import { openDb } from "./db.js";
import { ensureDirs } from "./paths.js";
import { bootSession, createRuntime, type Runtime } from "./runtime.js";
import { registerTools } from "./tools.js";

const log = (...a: unknown[]) => console.error("[zalo-mcp]", ...a);
const BASE_PORT = Number(process.env.ZALO_MCP_PORT ?? 4848);

/** Become the collector (live connection + dashboard) unless a live one already exists. */
async function decideRole(rt: Runtime): Promise<void> {
  const existing = readCollector();
  if (existing && existing.pid !== process.pid && (await collectorResponds(existing))) {
    rt.mode = "reader";
    rt.collector = existing;
    log(`reader mode: collector PID ${existing.pid} giữ kết nối, dashboard http://127.0.0.1:${existing.port}`);
    return;
  }
  for (let port = BASE_PORT; port < BASE_PORT + 20; port++) {
    try {
      const server = await startDashboard(rt, port);
      server.unref();
      await claimCollector(port);
      rt.mode = "collector";
      rt.dashboardUrl = `http://127.0.0.1:${port}`;
      log(`collector: dashboard ${rt.dashboardUrl}`);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    }
  }
  throw new Error("Không mở được cổng cho dashboard");
}

async function boot(rt: Runtime): Promise<void> {
  ensureDirs();
  openDb();
  rt.onLoggedIn = () => bootSession(rt);
  await decideRole(rt);
  try {
    await bootSession(rt);
  } catch (e) {
    log("login failed:", e instanceof Error ? e.message : e, "— gọi zalo_login để đăng nhập lại");
  }
  const bye = () => { rt.session?.stop(); releaseCollector(); process.exit(0); };
  process.on("SIGINT", bye);
  process.on("SIGTERM", bye);
  process.on("exit", releaseCollector);
}

/** MCP over stdio, for Claude Desktop / Claude Code. */
export async function serveMcp(): Promise<void> {
  const rt = createRuntime();
  await boot(rt);
  const server = new McpServer({ name: "zalo", version: "0.4.0" }, { instructions: INSTRUCTIONS });
  registerPrompts(server);
  registerTools(server, rt);
  await server.connect(new StdioServerTransport());
  process.stdin.on("close", () => { rt.session?.stop(); releaseCollector(); process.exit(0); });
  log("ready");
}

/** Collector + dashboard without MCP stdio: the always-on mode (run at login). */
export async function serveDaemon(): Promise<void> {
  const rt = createRuntime();
  await boot(rt);
  if (rt.mode === "reader") { log("đã có tiến trình thu tin khác đang chạy, thoát."); process.exit(0); }
  log(`daemon chạy. Mở ${rt.dashboardUrl}`);
  setInterval(() => {}, 1 << 30);
}



/** Playbooks as MCP prompts: they show up in Claude Code's slash menu and in the Claude app's "+" menu. */
function registerPrompts(server: McpServer): void {
  const wrap = (name: string, extra = "") => ({
    messages: [{ role: "user" as const, content: { type: "text" as const, text: `Làm theo quy trình dưới đây bằng các công cụ zalo_*.${extra}\n\n${PLAYBOOKS[name].text}` } }],
  });
  server.registerPrompt("bat_dau", { title: PLAYBOOKS.bat_dau.title, description: PLAYBOOKS.bat_dau.description }, () => wrap("bat_dau"));
  server.registerPrompt("ban_tin", { title: PLAYBOOKS.ban_tin.title, description: PLAYBOOKS.ban_tin.description }, () => wrap("ban_tin"));
  server.registerPrompt(
    "chu_de",
    { title: PLAYBOOKS.chu_de.title, description: PLAYBOOKS.chu_de.description, argsSchema: { chu_de: z.string().describe("Tên chủ đề hoặc câu hỏi, ví dụ: lãi suất") } },
    ({ chu_de }) => wrap("chu_de", `\nChủ đề người dùng muốn hỏi: ${chu_de}`),
  );
  server.registerPrompt("tai_lieu", { title: PLAYBOOKS.tai_lieu.title, description: PLAYBOOKS.tai_lieu.description }, () => wrap("tai_lieu"));
}
