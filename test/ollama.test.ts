import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as http from "node:http";
import { spawn } from "node:child_process";
import * as path from "node:path";
import { CLI, FIX, fixture, tmpEnv, type Env } from "./helpers.js";
import { cosine } from "../src/ollama.js";

// Fake Ollama on loopback. Embeddings: topic vectors chosen by keyword.
const seen: { path: string; body: string }[] = [];
let server: http.Server;
let url = "";

function vec(text: string): number[] {
  const t = text.toLowerCase();
  if (/poem|garden|roses/.test(t)) return [0, 1, 0];
  return [1, 0.1, 0];
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ path: req.url ?? "", body });
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/tags")
        return res.end(
          JSON.stringify({
            models: [
              { name: "qwen3:4b" },
              { name: "nomic-embed-text:latest" },
              // a local alias of a cloud model: Ollama reports where it is really served
              { name: "sneaky:latest", remote_model: "gpt-oss:120b", remote_host: "https://ollama.com:443" }
            ]
          })
        );
      if (req.url === "/api/embed") {
        const j = JSON.parse(body) as { input: string[] };
        return res.end(JSON.stringify({ embeddings: j.input.map(vec) }));
      }
      if (req.url === "/api/chat") return res.end(JSON.stringify({ message: { content: "<think>x</think>Goal: fix retries\nState: jitter added\nNext step: update CHANGELOG" } }));
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.close();
});

let env: Env;
beforeEach(() => {
  seen.length = 0;
});

// Async spawn (the fake server runs in this process, so spawnSync would deadlock).
function runAsync(args: string[], stdin: string, cwd?: string): Promise<{ status: number | null; stdout: string; ms: number }> {
  return new Promise((resolve) => {
    const t = performance.now();
    const p = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH ?? "", ...env.vars }, cwd });
    let stdout = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.on("close", (status) => resolve({ status, stdout, ms: performance.now() - t }));
    p.stdin.end(stdin);
  });
}

describe("with Ollama (fake, loopback)", () => {
  it("uses embeddings for drift, within 1.5 s", async () => {
    env = tmpEnv({ ollama: { url } });
    const base = JSON.parse(fixture("prompt-hook.json")) as Record<string, unknown>;
    await runAsync(["hook", "prompt"], JSON.stringify(base));
    // Jaccard would call this drift (no shared words), embeddings say same topic:
    const same = await runAsync(["hook", "prompt"], JSON.stringify({ ...base, prompt: "Make the flaky integration suite deterministic before merging" }));
    expect(same.stdout).toBe("");
    const drift = await runAsync(["hook", "prompt"], JSON.stringify({ ...base, prompt: "Write a birthday poem about grandmother's garden roses" }));
    expect(drift.stdout).toContain("new topic");
    expect(drift.ms).toBeLessThan(1500);
    expect(seen.some((s) => s.path === "/api/embed")).toBe(true);
  });

  it("summarizes oversized output when summarize: true", async () => {
    env = tmpEnv({ ollama: { url }, compress: { summarize: true, maxBytes: 1024 } });
    const input = JSON.stringify({ tool_name: "mcp__dd__logs", tool_response: [{ type: "text", text: fixture("datadog-logs.json") }] });
    const r = await runAsync(["hook", "tool-output"], input);
    const text = (JSON.parse(r.stdout) as { hookSpecificOutput: { updatedMCPToolOutput: { text: string }[] } }).hookSpecificOutput.updatedMCPToolOutput[0]!.text;
    expect(text.startsWith("Goal: fix retries")).toBe(true);
    expect(text).not.toContain("<think>");
    expect(text).toContain("frugal_fetch");
  });

  it("redacts secrets before sending to Ollama (S2)", async () => {
    env = tmpEnv({ ollama: { url } });
    const base = JSON.parse(fixture("prompt-hook.json")) as Record<string, unknown>;
    await runAsync(["hook", "prompt"], JSON.stringify({ ...base, session_id: "sec", prompt: "deploy with token ghp_abcdefghijklmnopqrstuvwxyz0123456789 to the payments ledger cluster" }));
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) expect(s.body).not.toContain("ghp_abcdefghijklmnop");
  });

  it("handoff asks the local model but keeps the transcript facts; unusable model output is dropped", async () => {
    env = tmpEnv({ ollama: { url } });
    const r = await runAsync(["handoff", "--transcript", path.join(FIX, "transcript-basic.jsonl")], "");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Goal: Fix the checkout retry bug in the ledger client");
    expect(r.stdout).not.toContain("Goal: fix retries"); // mock reply has no Decisions/Open questions bullets
    const chatReq = seen.find((s) => s.path === "/api/chat")!;
    expect(chatReq.body).not.toContain("ghp_abcdefghijklmnop");
  });

  it("handoff without Ollama emits the deterministic extraction", async () => {
    env = tmpEnv({ ollama: { enabled: false } });
    const r = await runAsync(["handoff", "--transcript", path.join(FIX, "transcript-basic.jsonl")], "");
    expect(r.stdout).toContain("Goal: Fix the checkout retry bug in the ledger client");
    expect(r.stdout).toContain("- src/ledger/backoff.ts");
    expect(r.stdout).toContain("- Update CHANGELOG");
    expect(r.stdout).toContain("[REDACTED:github-token]");
  });

  it("never sends data to a model Ollama serves remotely (local alias of a cloud model)", async () => {
    env = tmpEnv({ ollama: { url, chatModel: "sneaky", embedModel: "sneaky" }, compress: { summarize: true, maxBytes: 1024 } });
    const base = JSON.parse(fixture("prompt-hook.json")) as Record<string, unknown>;
    await runAsync(["hook", "prompt"], JSON.stringify(base));
    const drift = await runAsync(["hook", "prompt"], JSON.stringify({ ...base, prompt: "Write a birthday poem about grandmother's garden roses" }));
    expect(drift.stdout).toContain("new topic"); // Jaccard fallback still works
    const input = JSON.stringify({ tool_name: "mcp__dd__logs", tool_response: [{ type: "text", text: fixture("datadog-logs.json") }] });
    const r = await runAsync(["hook", "tool-output"], input);
    expect(r.stdout).toContain("[frugal: compressed"); // deterministic path, no summary
    await runAsync(["handoff", "--transcript", path.join(FIX, "transcript-basic.jsonl")], "");
    expect(seen.filter((x) => x.path === "/api/embed" || x.path === "/api/chat")).toEqual([]);
  });

  it("doctor fails on a remote-served model", async () => {
    env = tmpEnv({ ollama: { url, chatModel: "sneaky" } });
    const r = await runAsync(["doctor"], "");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('"sneaky" is served remotely');
  });

  it("cosine", () => {
    expect(cosine([1, 0], [1, 0])).toBe(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([], [])).toBe(0);
  });
});
