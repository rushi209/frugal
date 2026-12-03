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
    const m = /\[frugal: compressed ([\d.]+)KB → ([\d.]+)KB \(−\d+%\)[^\]]* Full output: call frugal_fetch with id "([0-9a-f]{64})"\]/.exec(text);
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

  it.each(["mcp__filesystem__read_text_file", "mcp__filesystem__read_multiple_files", "mcp__github__get_file_contents"])(
    "never rewrites file contents from %s",
    (tool) => {
      const file = "same   spacing\n".repeat(400) + JSON.stringify({ a: null, self: "x".repeat(3000) });
      expect(run(["hook", "tool-output"], hookInput(tool, [{ type: "text", text: file }]), env).stdout).toBe("");
    }
  );

  it("honours per-tool skip rules", () => {
    env = tmpEnv({ ollama: { enabled: false }, compress: { tools: { "mcp__jira__*": { skip: true } } } });
    const r = run(["hook", "tool-output"], hookInput("mcp__jira__search", [{ type: "text", text: fixture("jira-search.json") }]), env);
    expect(r.stdout).toBe("");
  });
});

describe("oversized results spilled to a file by Claude Code", () => {
  // Pointer format observed from Claude Code 2.1.168 (see fixtures/spill-pointer.txt).
  const pointer = (p: string) => fixture("spill-pointer.txt").replaceAll("{PATH}", p);

  function setup(env: Env) {
    const proj = path.join(env.claude, "projects", "-work");
    const tr = path.join(proj, "sess-1.jsonl");
    const dir = path.join(proj, "sess-1", "tool-results");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tr, "");
    const f = path.join(dir, "mcp-jira-search-1.txt");
    fs.writeFileSync(f, fixture("jira-search.json"));
    return { tr, f };
  }

  it("reads the spilled file and returns compressed content instead of the pointer", () => {
    const { tr, f } = setup(env);
    const input = JSON.stringify({ session_id: "sess-1", transcript_path: tr, tool_name: "mcp__jira__search", tool_response: pointer(f) });
    const r = run(["hook", "tool-output"], input, env);
    const out = JSON.parse(r.stdout) as { hookSpecificOutput: { updatedMCPToolOutput: string } };
    expect(typeof out.hookSpecificOutput.updatedMCPToolOutput).toBe("string");
    expect(out.hookSpecificOutput.updatedMCPToolOutput).toContain("PAY-100");
    expect(out.hookSpecificOutput.updatedMCPToolOutput).toMatch(/\[frugal: compressed 116\.6KB → /);
  });

  it("keeps Claude Code's pointer when the cleaned output would still be over the MCP limit", () => {
    const { tr, f } = setup(env);
    // ~300KB JSON that prunes to ~150KB: well compressed, but still over 25k tokens
    const rows = Array.from({ length: 300 }, (_, i) => ({ i, text: "x".repeat(480), a: null, b: "", c: [], d: {}, self: "https://x/" + "y".repeat(400) }));
    fs.writeFileSync(f, JSON.stringify(rows));
    const input = JSON.stringify({ session_id: "sess-1", transcript_path: tr, tool_name: "mcp__docs__search", tool_response: pointer(f) });
    expect(run(["hook", "tool-output"], input, env).stdout).toBe("");
    // a higher limit lets it through
    const r = run(["hook", "tool-output"], input, env, { MAX_MCP_OUTPUT_TOKENS: "200000" });
    expect(r.stdout).toContain("updatedMCPToolOutput");
  });

  it("refuses files outside the session's tool-results dir", () => {
    const { tr } = setup(env);
    const outside = path.join(env.home, "secret.txt");
    fs.writeFileSync(outside, "x".repeat(10000));
    for (const p of [outside, path.join(env.claude, "projects", "-work", "sess-1", "tool-results", "..", "..", "..", "..", "secret.txt")]) {
      const input = JSON.stringify({ session_id: "sess-1", transcript_path: tr, tool_name: "mcp__jira__search", tool_response: pointer(p) });
      const r = run(["hook", "tool-output"], input, env);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
    }
  });

  it("refuses a symlinked spill file", () => {
    const { tr, f } = setup(env);
    const outside = path.join(env.home, "secret.txt");
    fs.writeFileSync(outside, "x".repeat(10000));
    fs.rmSync(f);
    fs.symlinkSync(outside, f);
    const input = JSON.stringify({ session_id: "sess-1", transcript_path: tr, tool_name: "mcp__jira__search", tool_response: pointer(f) });
    const r = run(["hook", "tool-output"], input, env);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });
});
