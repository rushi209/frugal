// `frugal mcp`: a tiny stdio MCP server exposing one tool, frugal_fetch.
// Newline-delimited JSON-RPC 2.0, no dependencies, reads only frugal's own cache.
import * as readline from "node:readline";
import { getOriginal, sliceText } from "./cache.js";
import { VERSION } from "./version.js";
import { recordSafe } from "./metrics.js";

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const PAGE = 50_000;

export const FETCH_TOOL = {
  name: "frugal_fetch",
  description:
    "Return the full original output of an MCP tool call that frugal compressed. Use the id from a '[frugal: compressed …]' note. Large outputs are paged: pass the returned next offset to continue.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "The id from the frugal note (64 hex chars)." },
      offset: { type: "integer", minimum: 0, description: "Character offset to start from (default 0)." },
      limit: { type: "integer", minimum: 1, maximum: 200000, description: `Max characters to return (default ${PAGE}).` }
    },
    required: ["id"],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true, openWorldHint: false }
};

type Req = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

export function handleRpc(req: Req): object | undefined {
  const isNotification = req.id === undefined || req.id === null;
  const reply = (result: unknown) => (isNotification ? undefined : { jsonrpc: "2.0", id: req.id, result });
  const fail = (code: number, message: string) => (isNotification ? undefined : { jsonrpc: "2.0", id: req.id, error: { code, message } });

  switch (req.method) {
    case "initialize": {
      const asked = typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : "";
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "frugal", version: VERSION },
        instructions: "frugal_fetch returns the original output of MCP tool calls that frugal compressed."
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: [FETCH_TOOL] });
    case "tools/call": {
      const name = req.params?.name;
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      if (name !== "frugal_fetch") return fail(-32602, `unknown tool: ${String(name)}`);
      const id = typeof args.id === "string" ? args.id.trim().toLowerCase() : "";
      const offset = Number.isInteger(args.offset) ? Math.max(0, args.offset as number) : 0;
      const limit = Number.isInteger(args.limit) ? Math.min(200_000, Math.max(1, args.limit as number)) : PAGE;
      const entry = getOriginal(id);
      if (!entry) {
        return reply({
          isError: true,
          content: [{ type: "text", text: `frugal: no cached output for id "${id}" (expired, purged, or wrong id).` }]
        });
      }
      // Fetch-back rate per tool: saved tokens that get re-read are not savings.
      if (offset === 0) recordSafe({ ts: Date.now(), kind: "fetch", tool: entry.tool, bytesOut: entry.text.length });
      const { chunk, next, total } = sliceText(entry.text, offset, limit);
      const tail = next !== undefined ? `\n[frugal: showing ${offset}-${next} of ${total} chars; call frugal_fetch with offset ${next} for more]` : "";
      return reply({ content: [{ type: "text", text: chunk + tail }] });
    }
    default:
      if (req.method?.startsWith("notifications/")) return undefined;
      return fail(-32601, `method not found: ${String(req.method)}`);
  }
}

export function runMcpServer(): Promise<void> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let res: object | undefined;
      try {
        const msg: unknown = JSON.parse(line);
        if (Array.isArray(msg)) {
          const out = msg.map((m) => handleRpc(m as Req)).filter(Boolean);
          if (out.length) process.stdout.write(JSON.stringify(out) + "\n");
          return;
        }
        res = handleRpc(msg as Req);
      } catch {
        res = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
      }
      if (res) process.stdout.write(JSON.stringify(res) + "\n");
    });
    rl.on("close", () => resolve());
  });
}
