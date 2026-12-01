import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync } from "node:fs";
const [out, name, json, command, ...args] = process.argv.slice(2);
const c = new Client({ name: "bench", version: "0" });
await c.connect(new StdioClientTransport({ command, args, env: process.env, stderr: "ignore" }));
const r = await c.callTool({ name, arguments: JSON.parse(json) });
writeFileSync(out, JSON.stringify(r.content));
await c.close();
