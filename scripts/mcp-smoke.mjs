// MCP client against `serve`: checks what Claude actually sees (instructions, prompts, tools) and calls the read tools.
// Usage: ZALO_MCP_HOME=~/.zalo-mcp-test node scripts/mcp-smoke.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node", args: ["dist/cli.js", "serve"],
  env: { ...process.env, ZALO_MCP_HOME: process.env.ZALO_MCP_HOME },
  stderr: "pipe",
});
const client = new Client({ name: "smoke", version: "0" });
await client.connect(transport);
const show = (label, r, n = 700) => {
  const t = r.content.map((c) => (c.type === "text" ? c.text : `<${c.type} ${c.mimeType ?? ""} ${String(c.data ?? "").length}b64>`)).join("\n");
  console.log(`\n=== ${label}${r.isError ? " [ERROR]" : ""} ===\n${t.slice(0, n)}${t.length > n ? "\n…(" + t.length + " chars)" : ""}`);
  return t;
};

const instr = client.getInstructions() ?? "";
console.log(`INSTRUCTIONS: ${instr.length} chars${instr.length > 2000 ? "  [WARN: Claude Code truncates long instructions]" : ""}`);
const prompts = await client.listPrompts();
console.log("PROMPTS:", prompts.prompts.map((p) => p.name).join(", "));
const tools = await client.listTools();
console.log("TOOLS:", tools.tools.map((t) => t.name).join(", "));

await new Promise((r) => setTimeout(r, 4000)); // let login + listener settle
show("zalo_status", await client.callTool({ name: "zalo_status", arguments: {} }), 1200);
show("zalo_playbook ban_tin", await client.callTool({ name: "zalo_playbook", arguments: { name: "ban_tin" } }), 400);
const pr = await client.getPrompt({ name: "chu_de", arguments: { chu_de: "Chứng khoán" } });
console.log("\n=== prompt chu_de ===\n" + pr.messages.map((m) => m.content.text).join("\n").slice(0, 300));
show("zalo_topics", await client.callTool({ name: "zalo_topics", arguments: {} }), 900);
show("zalo_topics topic=Chứng khoán", await client.callTool({ name: "zalo_topics", arguments: { topic: "Chứng khoán", since_hours: 72, limit: 4 } }), 900);
show("zalo_get_brief", await client.callTool({ name: "zalo_get_brief", arguments: {} }), 700);
show("zalo_search 'chinh tri'", await client.callTool({ name: "zalo_search", arguments: { query: "chinh tri", limit: 3 } }), 900);
const files = show("zalo_list_files", await client.callTool({ name: "zalo_list_files", arguments: { since_days: 14 } }), 1200);
const pid = Number(files.split("\n").find((l) => l.includes(".pdf"))?.match(/#(\d+)/)?.[1]);
if (pid) show("zalo_read_file (pdf)", await client.callTool({ name: "zalo_read_file", arguments: { message_id: pid, max_chars: 1500 } }), 1100);
show("zalo_send_message preview (not sent)", await client.callTool({ name: "zalo_send_message", arguments: { chat: "Đừng Học Nữa", message: "test xem trước, không gửi" } }), 500);
await client.close();
process.exit(0);
