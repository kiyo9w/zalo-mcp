// Usage: node scripts/mcp-call.mjs <tool> '<json args>'   (acts as an MCP client against `serve`)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [tool, args = "{}"] = process.argv.slice(2);
const t = new StdioClientTransport({ command: "node", args: ["dist/cli.js", "serve"], env: { ...process.env }, stderr: "pipe" });
const c = new Client({ name: "cli", version: "0" });
await c.connect(t);
const r = await c.callTool({ name: tool, arguments: JSON.parse(args) });
console.log(r.content.map((x) => (x.type === "text" ? x.text : `<${x.type}>`)).join("\n"));
await c.close();
process.exit(r.isError ? 1 : 0);
