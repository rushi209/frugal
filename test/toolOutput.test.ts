import { beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLI, fixture, run, tmpEnv, type Env } from "./helpers.js";
import { redact } from "../src/redact.js";
import { readMetrics } from "../src/metrics.js";

let env: Env;
beforeEach(() => {
  env = tmpEnv();
});

function hookInput(tool: string, response: unknown) {
  return JSON.stringify({
    session_id: "s1",
    transcript_path: "/nonexistent",
    cwd: "/work",
    hook_event_name: "PostToolUse",
    tool_name: tool,
    tool_input: { jql: "project = PAY" },
    tool_response: response,
    tool_use_id: "toolu_1"
  });
}

type Out = { hookSpecificOutput: { hookEventName: string; updatedMCPToolOutput: { type: string; text: string }[] } };

describe("PostToolUse hook: tool-output", () => {
  it("compresses a large MCP result and keeps the original for frugal_fetch", async () => {
    const raw = fixture("jira-search.json");
    const r = run(["hook", "tool-output"], hookInput("mcp__jira__search", [{ type: "text", text: raw }]), env);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as Out;
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    const blocks = out.hookSpecificOutput.updatedMCPToolOutput;
    expect(blocks).toHaveLength(1);
    const text = blocks[0]!.text;
    expect(Buffer.byteLength(text)).toBeLessThan(raw.length / 2);
    const m = /\[frugal: compressed ([\d.]+)KB → ([\d.]+)KB\. Full output: call frugal_fetch with id "([0-9a-f]{64})"\]/.exec(text);
    expect(m).not.toBeNull();

    // Fetch the original back through a real MCP client talking to `frugal mcp`.
    const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp"], env: { ...env.vars, PATH: process.env.PATH ?? "" } });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(["frugal_fetch"]);
    let got = "";
    let offset = 0;
    for (let i = 0; i < 10; i++) {
      const res = (await client.callTool({ name: "frugal_fetch", arguments: { id: m![3], offset } })) as { content: { text: string }[] };
      const t = res.content[0]!.text;
      const more = /\n\[frugal: showing \d+-(\d+) of \d+ chars; call frugal_fetch with offset (\d+) for more\]$/.exec(t);
      if (more) {
        got += t.slice(0, more.index);
        offset = Number(more[2]);
      } else {
        got += t;
        break;
      }
    }
    expect(got).toBe(redact(raw)); // exact original (with secrets redacted, S2)
    expect(got).toBe(raw); // this fixture has no secrets, so byte-identical
    const bad = (await client.callTool({ name: "frugal_fetch", arguments: { id: "../../etc/passwd" } })) as { isError?: boolean };
    expect(bad.isError).toBe(true);
    await client.close();

    const ev = readMetrics().filter((e) => e.kind === "compress");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.tool).toBe("mcp__jira__search");
    expect(JSON.stringify(ev)).not.toContain("PAY-1"); // no content in metrics
  });

  it("handles the {content:[...]} shape and keeps non-text blocks", () => {
    const raw = fixture("datadog-logs.json");
    const img = { type: "image", data: "AAAA", mimeType: "image/png" };
    const r = run(["hook", "tool-output"], hookInput("mcp__datadog__logs", { content: [img, { type: "text", text: raw }] }), env);
    const out = JSON.parse(r.stdout) as { hookSpecificOutput: { updatedMCPToolOutput: { content: unknown[] } } };
    const c = out.hookSpecificOutput.updatedMCPToolOutput.content;
    expect(c[0]).toEqual(img);
    expect((c[1] as { text: string }).text).toContain("[frugal: compressed");
  });

  it("redacts secrets before caching", () => {
    const raw = JSON.stringify({ items: Array.from({ length: 50 }, (_, i) => ({ i, note: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789 padding padding padding" })) });
    const r = run(["hook", "tool-output"], hookInput("mcp__x__y", [{ type: "text", text: raw }]), env);
    expect(r.stdout).not.toContain("ghp_abcdefghijklmnop");
    const cacheDir = path.join(env.data, "frugal", "cache");
    for (const f of fs.readdirSync(cacheDir)) expect(fs.readFileSync(path.join(cacheDir, f), "utf8")).not.toContain("ghp_abcdefghijklmnop");
  });

  it.each([
    ["non-MCP tool", "Bash", [{ type: "text", text: "x".repeat(50000) }]],
    ["small output", "mcp__a__b", [{ type: "text", text: '{"a":1}' }]],
    ["own fetch tool", "mcp__frugal__frugal_fetch", [{ type: "text", text: fixture("jira-search.json") }]],
    ["unknown shape", "mcp__a__b", 42]
  ])("leaves %s untouched (no output)", (_n, tool, resp) => {
    const r = run(["hook", "tool-output"], hookInput(tool as string, resp), env);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("honours per-tool skip rules", () => {
    env = tmpEnv({ ollama: { enabled: false }, compress: { tools: { "mcp__jira__*": { skip: true } } } });
    const r = run(["hook", "tool-output"], hookInput("mcp__jira__search", [{ type: "text", text: fixture("jira-search.json") }]), env);
    expect(r.stdout).toBe("");
  });
});
