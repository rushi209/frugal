// Usage: node bench/http-save.mjs <out.json> <url> <tool> <jsonArgs>  -> saves content blocks
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { writeFileSync } from "node:fs";
const [out, url, name, json] = process.argv.slice(2);
const c = new Client({ name: "bench", version: "0" });
await c.connect(new StreamableHTTPClientTransport(new URL(url)));
const r = await c.callTool({ name, arguments: JSON.parse(json) });
writeFileSync(out, JSON.stringify(r.content));
await c.close();
