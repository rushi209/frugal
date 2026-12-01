import { beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { FIX, fixture, run, tmpEnv, type Env } from "./helpers.js";
import { accumulateCost, emptyCostState, extractFacts, lastContextTokens } from "../src/transcript.js";
import { renderStatus } from "../src/statusline.js";
import { validateConfig } from "../src/config.js";
import { loadLedger, totals } from "../src/spend.js";

const T = path.join(FIX, "transcript-basic.jsonl");
let env: Env;
beforeEach(() => {
  env = tmpEnv();
});

const cfg = validateConfig({
  monthlyCap: 100,
  ollama: { enabled: false },
  prices: { "claude-opus-5-5": { inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1, cacheWritePerMTok: 12.5 } }
});

describe("transcript parser", () => {
  it("dedupes split messages, skips malformed lines", () => {
    const s = accumulateCost(T, emptyCostState(), (_m, u) => u.input + u.output + u.cacheRead + u.cacheWrite);
    // msg_1 counted once (20310), msg_2 21105, sidechain 1010, msg_3 21703
    expect(s.total).toBe(20310 + 21105 + 1010 + 21703);
  });

  it("is incremental and handles partial trailing lines", () => {
    const dir = fs.mkdtempSync(path.join(env.home, "t"));
    const f = path.join(dir, "t.jsonl");
    const lines = fixture("transcript-basic.jsonl").split("\n");
    fs.writeFileSync(f, lines.slice(0, 4).join("\n") + "\n" + lines[4]!.slice(0, 10));
    const price = (_m: string | undefined, u: { output: number }) => u.output;
    const a = accumulateCost(f, emptyCostState(), price);
    fs.writeFileSync(f, lines.join("\n"));
    const b = accumulateCost(f, a, price);
    const full = accumulateCost(f, emptyCostState(), price);
    expect(b.total).toBe(full.total);
    expect(b.total).toBe(300 + 100 + 10 + 200);
  });

  it("reads context size from the last main-thread message", () => {
    expect(lastContextTokens(T)).toBe(3 + 500 + 21000);
    expect(lastContextTokens("/nonexistent")).toBeUndefined();
  });

  it("extracts handoff facts", () => {
    const f = extractFacts(T);
    expect(f.goal).toBe("Fix the checkout retry bug in the ledger client");
    expect(f.lastPrompt).toBe("Now also add jitter to the backoff");
    expect(f.filesTouched).toEqual(["src/ledger/client.ts", "src/ledger/backoff.ts"]);
    expect(f.openTodos).toEqual(["Add backoff jitter (in progress)", "Update CHANGELOG"]);
    expect(f.lastError).toContain("expected 3 retries");
  });
});

describe("statusline", () => {
  it("renders from the documented status line JSON in < 100 ms", () => {
    const input = JSON.parse(fixture("statusline-full.json")) as Record<string, unknown>;
    const t = performance.now();
    const s = renderStatus(input, cfg, Date.now(), false);
    expect(performance.now() - t).toBeLessThan(100);
    expect(s).toBe("frugal ▸ $1.25 today · $1.25/$100 month (1%) · ctx 88k");
  });

  it("adds only deltas of the cumulative session cost", () => {
    const input = JSON.parse(fixture("statusline-full.json")) as Record<string, unknown>;
    const now = Date.now();
    renderStatus(input, cfg, now, false);
    renderStatus(input, cfg, now, false); // same total again: no double count
    renderStatus({ ...input, cost: { total_cost_usd: 2 } }, cfg, now, false);
    renderStatus({ ...input, session_id: "other", cost: { total_cost_usd: 0.5 } }, cfg, now, false);
    expect(totals(loadLedger(), now).today).toBeCloseTo(2.5);
  });

  it("falls back to transcript × price table", () => {
    const s = renderStatus({ session_id: "t1", transcript_path: T, model: { id: "claude-opus-5-5" } }, cfg, Date.now(), false);
    expect(s).toMatch(/^frugal ▸ \$0\.\d\d today · \$0\.\d\d\/\$100 month \(\d+%\) · ctx 22k$/);
  });

  it("colours by cap percentage", () => {
    const input = JSON.parse(fixture("statusline-full.json")) as Record<string, unknown>;
    expect(renderStatus({ ...input, cost: { total_cost_usd: 75 } }, cfg, Date.now(), true)).toContain("\u001b[33m");
    expect(renderStatus({ ...input, cost: { total_cost_usd: 95 } }, cfg, Date.now(), true)).toContain("\u001b[31m");
  });

  it("does not crash on missing or null fields", () => {
    expect(renderStatus(JSON.parse(fixture("statusline-minimal.json")), cfg, Date.now(), false)).toBe("frugal ▸ waiting for usage");
    expect(renderStatus({}, cfg, Date.now(), false)).toBe("frugal ▸ waiting for usage");
    expect(renderStatus({ session_id: "../../x", cost: "nope", context_window: 5 }, cfg, Date.now(), false)).toBe("frugal ▸ waiting for usage");
  });

  it("CLI prints one line and exits 0", () => {
    const r = run(["statusline"], fixture("statusline-full.json"), env, { NO_COLOR: "1" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("frugal ▸ $1.25 today · $1.25 month · ctx 88k\n");
  });
});

describe("subagent spend", () => {
  it("adds subagent transcripts to the session cost (transcript fallback)", () => {
    const env2 = tmpEnv();
    const proj = path.join(env2.claude, "projects", "-work");
    fs.mkdirSync(path.join(proj, "s9", "subagents"), { recursive: true });
    const main = path.join(proj, "s9.jsonl");
    fs.copyFileSync(T, main);
    const sub = { type: "assistant", isSidechain: true, message: { id: "sub_1", model: "claude-opus-5-5", usage: { input_tokens: 100000, output_tokens: 0 } } };
    fs.writeFileSync(path.join(proj, "s9", "subagents", "agent-1.jsonl"), JSON.stringify(sub) + "\n");
    const now = Date.now();
    renderStatus({ session_id: "s9", transcript_path: main }, cfg, now, false);
    const withSub = totals(loadLedger(), now).today;
    fs.rmSync(path.join(env2.data, "frugal", "spend.json"));
    fs.rmSync(path.join(proj, "s9", "subagents"), { recursive: true });
    renderStatus({ session_id: "s9", transcript_path: main }, cfg, now, false);
    const mainOnly = totals(loadLedger(), now).today;
    expect(withSub - mainOnly).toBeCloseTo(1.0); // 100k input tokens × $10/MTok
  });
});
