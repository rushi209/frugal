import { beforeEach, describe, expect, it } from "vitest";
import * as path from "node:path";
import { FIX, fixture, run, tmpEnv, type Env } from "./helpers.js";
import { jaccard, keywords } from "../src/hooks/prompt.js";

let env: Env;
beforeEach(() => {
  env = tmpEnv();
});

const base = JSON.parse(fixture("prompt-hook.json")) as Record<string, unknown>;
const send = (prompt: string, extra: Record<string, unknown> = {}) => run(["hook", "prompt"], JSON.stringify({ ...base, ...extra, prompt }), env);

describe("hook prompt", () => {
  it("captures the goal silently, flags a clear topic change once", () => {
    const first = send(base.prompt as string);
    expect(first.status).toBe(0);
    expect(first.stdout).toBe("");
    const onTopic = send("The ledger retry logic still times out on checkout, add exponential backoff to the payments client");
    expect(onTopic.stdout).toBe("");
    const drift = send("Write a birthday poem about my grandmother's garden roses and tulips in spring");
    expect(drift.status).toBe(0);
    const out = JSON.parse(drift.stdout) as { systemMessage: string; hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(out.systemMessage).toContain('frugal: this looks like a new topic. Run "frugal handoff"');
    expect(out.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(out.hookSpecificOutput.additionalContext).toContain("frugal handoff");
    // cooldown: no repeat nagging
    expect(send("Compose a limerick about violets, daisies and sunflower meadows").stdout).toBe("");
  });

  it("ignores short follow-ups and slash commands", () => {
    send(base.prompt as string);
    expect(send("yes do it").stdout).toBe("");
    expect(send("/compact summarise everything about gardening roses and tulips").stdout).toBe("");
  });

  it("warns on context bloat from the transcript", () => {
    env = tmpEnv({ ollama: { enabled: false }, contextWarnTokens: 10000 });
    const tp = path.join(FIX, "transcript-basic.jsonl");
    send(base.prompt as string, { transcript_path: tp });
    const r = send("The payments ledger retry logic needs exponential backoff for checkout timeouts", { transcript_path: tp });
    expect(JSON.parse(r.stdout).systemMessage).toContain("context is 22k tokens");
    // grows < 20%: no repeat
    expect(send("Checkout ledger retry timeouts with payments backoff again please", { transcript_path: tp }).stdout).toBe("");
  });

  it("finishes in under 300 ms without Ollama", () => {
    send(base.prompt as string);
    const r = send("Write a birthday poem about my grandmother's garden roses and tulips in spring");
    expect(r.status).toBe(0);
    expect(r.ms).toBeLessThan(300);
  });

  it("falls back quickly when Ollama is enabled but not running", () => {
    env = tmpEnv({ ollama: { enabled: true, url: "http://127.0.0.1:9" } });
    send(base.prompt as string);
    const r = send("Write a birthday poem about my grandmother's garden roses and tulips in spring");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("new topic");
    expect(r.ms).toBeLessThan(1500);
  });

  it("keywords + jaccard basics", () => {
    expect(keywords("Fix the failing tests in the ledger client!")).toEqual(["failing", "test", "ledger", "client"]);
    expect(jaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
  });
});
