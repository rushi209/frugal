import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fixture, run, tmpEnv } from "./helpers.js";

const toolInput = JSON.stringify({
  hook_event_name: "PostToolUse",
  tool_name: "mcp__jira__search",
  tool_response: [{ type: "text", text: fixture("jira-search.json") }]
});

const bashInput = JSON.stringify({
  session_id: "fb1",
  tool_name: "Bash",
  tool_input: { command: "npm install" },
  tool_response: { stdout: "same\n".repeat(900), stderr: "", interrupted: false, isImage: false }
});

const CASES: [string, string[], string][] = [
  ["bash", ["hook", "tool-output"], bashInput],
  ["prompt", ["hook", "prompt"], fixture("prompt-hook.json")],
  ["compress", ["hook", "tool-output"], toolInput],
  ["statusline", ["statusline"], fixture("statusline-full.json")]
];

describe("fail open (S5)", () => {
  it.each(CASES)("injected fault in %s: exit 0, no output", (point, args, stdin) => {
    const env = tmpEnv();
    const r = run(args, stdin, env, { FRUGAL_TEST_THROW: point });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it.each(CASES)("garbage stdin for %s: exit 0", (_p, args) => {
    const env = tmpEnv();
    for (const bad of ["", "not json", "[1,2]", "null", '{"tool_response":'])
      expect(run(args, bad, env).status).toBe(0);
  });

  it.each(CASES)("invalid config for %s: exit 0, no output", (_p, args, stdin) => {
    const env = tmpEnv();
    fs.writeFileSync(path.join(env.config, "frugal", "config.json"), '{"telemetry": true}');
    const r = run(args, stdin, env);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("symlinked data dir: tool output hook forwards original (no output)", () => {
    const env = tmpEnv();
    fs.mkdirSync(env.data, { recursive: true });
    fs.mkdirSync(path.join(env.home, "evil"));
    fs.symlinkSync(path.join(env.home, "evil"), path.join(env.data, "frugal"));
    const r = run(["hook", "tool-output"], toolInput, env);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(fs.readdirSync(path.join(env.home, "evil"))).toEqual([]);
  });
});
