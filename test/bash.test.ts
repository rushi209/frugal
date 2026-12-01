import { beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { run, tmpEnv, type Env } from "./helpers.js";
import { cleanTerminalText, isFileRead, mainProgram } from "../src/hooks/bashOutput.js";

let env: Env;
beforeEach(() => {
  env = tmpEnv();
});

const BIG = Array.from({ length: 200 }, (_, i) => `line ${i} ${"x".repeat(20)}`).join("\n");

function bashInput(command: string, stdout: string, transcript: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    session_id: "sb1",
    transcript_path: transcript,
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command },
    tool_response: { stdout, stderr: "", interrupted: false, isImage: false, noOutputExpected: false, ...extra }
  });
}

type Out = { hookSpecificOutput: { updatedToolOutput: { stdout: string; stderr: string; interrupted: boolean } } };

describe("Bash: helpers", () => {
  it("finds the main program behind cd/env/sudo prefixes", () => {
    expect(mainProgram("cd /a/b && cat x")).toBe("cat");
    expect(mainProgram('cd "my dir"; FOO=1 sudo /usr/bin/sed -n 1,9p f')).toBe("sed");
    expect(mainProgram("npm test")).toBe("npm");
  });
  it("treats file-printing commands as file reads", () => {
    for (const c of ["cat a.ts", "cd x && head -50 f", "sed -n '1,80p' src/a.ts", "git show HEAD:src/a.ts"]) expect(isFileRead(c)).toBe(true);
    for (const c of ["npm test", "git status", "ls -la", "git show --stat HEAD"]) expect(isFileRead(c)).toBe(false);
  });
  it("cleans like a terminal shows it", () => {
    expect(cleanTerminalText("Downloading 10%\rDownloading 50%\rDownloading 100%\ndone")).toBe("Downloading 100%\ndone");
    expect(cleanTerminalText("\u001b[32mPASS\u001b[0m a.test.ts   ")).toBe("PASS a.test.ts");
    expect(cleanTerminalText("a\nwarn\nwarn\nwarn\nwarn\nb")).toBe("a\nwarn\n[frugal: previous line repeated 3 more times]\nb");
    expect(cleanTerminalText("x\ny\ny\nz")).toBe("x\ny\ny\nz"); // short runs untouched
    expect(cleanTerminalText("  indented  code\n\tkept")).toBe("  indented  code\n\tkept"); // inner/leading spacing kept
  });
});

describe("Bash: repeat-skip", () => {
  function transcript() {
    const t = path.join(env.home, "t.jsonl");
    fs.writeFileSync(t, '{"type":"user"}\n');
    return t;
  }

  it("replaces an exact repeat with a pointer and keeps the response shape", () => {
    const t = transcript();
    expect(run(["hook", "tool-output"], bashInput("npm test", BIG, t), env).stdout).toBe(""); // first time: shown as is
    fs.appendFileSync(t, '{"type":"assistant"}\n');
    const r = run(["hook", "tool-output"], bashInput("npm test", BIG, t), env);
    const out = (JSON.parse(r.stdout) as Out).hookSpecificOutput.updatedToolOutput;
    expect(out.stdout).toMatch(/^\[frugal: identical to the output of an earlier command in this session \(`npm test`, [\d.]+KB\)/);
    expect(out.stderr).toBe("");
    expect(out.interrupted).toBe(false);
  });

  it("never points at output that compaction or tool-result clearing removed", () => {
    for (const marker of ['{"type":"system","subtype":"compact_boundary"}', '{"type":"user","message":{"content":"[Old tool result content cleared]"}}']) {
      env = tmpEnv();
      const t = transcript();
      run(["hook", "tool-output"], bashInput("npm test", BIG, t), env);
      fs.appendFileSync(t, marker + "\n");
      expect(run(["hook", "tool-output"], bashInput("npm test", BIG, t), env).stdout).toBe("");
    }
  });

  it("expires after maxAgeMinutes", () => {
    env = tmpEnv({ ollama: { enabled: false }, bash: { maxAgeMinutes: 0 } });
    const t = transcript();
    run(["hook", "tool-output"], bashInput("npm test", BIG, t), env);
    expect(run(["hook", "tool-output"], bashInput("npm test", BIG, t), env).stdout).toBe("");
  });

  it("stores hashes and a redacted command only, never output", () => {
    const t = transcript();
    run(["hook", "tool-output"], bashInput("curl -H 'Authorization: Bearer abcdefghijklmnop' x", BIG, t), env);
    const s = fs.readFileSync(path.join(env.data, "frugal", "sessions", "sb1.bash.json"), "utf8");
    expect(s).not.toContain("line 1");
    expect(s).not.toContain("abcdefghijklmnop");
  });
});

describe("Bash: cleanup", () => {
  it("cleans noisy non-file output", () => {
    const noisy = Array.from({ length: 100 }, (_, i) => `\u001b[33mProgress ${i}%\u001b[0m\r`).join("") + "\nok\n" + "same\n".repeat(80);
    const r = run(["hook", "tool-output"], bashInput("npm install", noisy, transcriptPath()), env);
    const out = (JSON.parse(r.stdout) as Out).hookSpecificOutput.updatedToolOutput.stdout;
    expect(out).toContain("Progress 99%");
    expect(out).toContain("[frugal: previous line repeated 79 more times]");
    expect(out).not.toContain("\u001b");
  });

  it("never rewrites file contents, even noisy ones", () => {
    const file = "same\n".repeat(400) + "\u001b[31mred\u001b[0m   \n";
    expect(run(["hook", "tool-output"], bashInput("cat weird.txt", file, transcriptPath()), env).stdout).toBe("");
  });

  it("leaves small, image, and disabled cases alone", () => {
    expect(run(["hook", "tool-output"], bashInput("ls", "a\nb", transcriptPath()), env).stdout).toBe("");
    expect(run(["hook", "tool-output"], bashInput("x", BIG, transcriptPath(), { isImage: true }), env).stdout).toBe("");
    env = tmpEnv({ ollama: { enabled: false }, bash: { enabled: false } });
    expect(run(["hook", "tool-output"], bashInput("npm i", "same\n".repeat(900), transcriptPath()), env).stdout).toBe("");
  });

  function transcriptPath() {
    const t = path.join(env.home, `t-${Math.random()}.jsonl`);
    fs.writeFileSync(t, "");
    return t;
  }
});
