// Usage: node bench/list-tools.mjs <command> [args...]  -> prints tool names of a stdio MCP server
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [command, ...args] = process.argv.slice(2);
const c = new Client({ name: "bench", version: "0" });
await c.connect(new StdioClientTransport({ command, args, env: process.env }));
const { tools } = await c.listTools();
for (const t of tools) console.log(t.name);
if (process.env.CALL) {
  const [name, json] = process.env.CALL.split("|");
  const r = await c.callTool({ name, arguments: JSON.parse(json) });
  const text = r.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  console.log(`--- ${name}: ${Buffer.byteLength(text)} bytes`);
  console.log(text.slice(0, 600));
}
await c.close();
