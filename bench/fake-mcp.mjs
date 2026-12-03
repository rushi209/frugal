// Stdio MCP server serving the synthetic Jira/Datadog/Slack fixtures as compact JSON
// (compact, so frugal gets no credit for whitespace a real server might not send).
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chatSearch, issueSearch } from "./mcp-fixtures.mjs";

const FIX = join(import.meta.dirname, "..", "test", "fixtures");
const load = (f) => JSON.stringify(JSON.parse(readFileSync(join(FIX, f), "utf8")));
const TOOLS = {
  jira_search: { file: "jira-search.json", description: "Search Jira issues with JQL" },
  datadog_logs: { file: "datadog-logs.json", description: "Query Datadog logs" },
  slack_history: { file: "slack-history.json", description: "Read Slack channel history" },
  confluence_search: { file: "confluence-pages.json", description: "Search Confluence pages (returns storage-format bodies)" },
  chat_search: { gen: () => chatSearch().payload, description: "Search chat messages (returns markdown)" },
  issue_search: { gen: () => issueSearch().payload, description: "Search issues with JQL" }
};
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined) return;
  const ok = (result) => send({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize")
    return ok({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "incident", version: "0" } });
  if (m.method === "tools/list")
    return ok({
      tools: Object.entries(TOOLS).map(([name, t]) => ({
        name,
        description: t.description,
        inputSchema: { type: "object", properties: { query: { type: "string" } } }
      }))
    });
  if (m.method === "tools/call") {
    const t = TOOLS[m.params.name];
    if (!t) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "unknown tool" } });
    return ok({ content: [{ type: "text", text: t.gen ? JSON.stringify(t.gen()) : load(t.file) }] });
  }
  send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not found" } });
});
