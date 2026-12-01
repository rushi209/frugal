// Usage: node bench/http-dump.mjs <url> [toolName] [jsonArgs]  (lists tools if no toolName)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const [url, name, json] = process.argv.slice(2);
const c = new Client({ name: "bench", version: "0" });
await c.connect(new StreamableHTTPClientTransport(new URL(url)));
if (!name) { for (const t of (await c.listTools()).tools) console.log(t.name, JSON.stringify(t.inputSchema.properties)); }
else {
  const r = await c.callTool({ name, arguments: JSON.parse(json) });
  const text = r.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  console.log(`--- ${name}: ${Buffer.byteLength(text)} bytes`);
  console.log(text.slice(0, 700));
}
await c.close();
