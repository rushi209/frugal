import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { CLI, run, tmpEnv, type Env } from "./helpers.js";
import { chainStatus, mergeSettings } from "../src/init.js";

/** A `frugal` on PATH that runs this build, so the printed commands can be executed as a user would. */
function shim(env: Env): Record<string, string> {
  const bin = path.join(env.home, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "frugal"), `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH ?? ""}` };
}

function sh(cmd: string, env: Env, extra: Record<string, string>, input = ""): string {
  const r = spawnSync("sh", ["-c", cmd], { input, encoding: "utf8", env: { ...env.vars, ...extra } });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

const settingsCmd = (out: string) => out.split("\n").map((l) => l.trim()).find((l) => l.startsWith("( mkdir -p "));

describe("frugal init", () => {
  it("merge keeps existing settings and is idempotent", () => {
    const input = {
      model: "x",
      hooks: { PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "lint" }] }] },
      statusLine: { type: "command", command: "mine", padding: 2 }
    };
    const { settings, changes } = mergeSettings(input);
    expect(changes).toHaveLength(5);
    expect(settings.model).toBe("x");
    expect((settings.hooks as { PostToolUse: unknown[] }).PostToolUse).toHaveLength(2);
    expect((settings.statusLine as { padding: number }).padding).toBe(2);
    expect(input.hooks.PostToolUse).toHaveLength(1); // input not mutated
    expect(mergeSettings(settings).changes).toEqual([]);
  });

  it("printed command adds frugal to an existing settings.json, with a backup", () => {
    const env = tmpEnv();
    const extra = shim(env);
    const file = path.join(env.claude, "settings.json");
    fs.mkdirSync(env.claude, { recursive: true });
    const orig = { theme: "dark", statusLine: { type: "command", command: "printf 'it'\\''s mine'" } };
    fs.writeFileSync(file, JSON.stringify(orig));

    const out = run(["init"], "", env, extra).stdout;
    expect(out).toContain("frugal never edits your files");
    const cmd = settingsCmd(out);
    expect(cmd).toBeDefined();
    expect(fs.readFileSync(file, "utf8")).toBe(JSON.stringify(orig)); // init itself wrote nothing

    sh(cmd!, env, extra);
    const merged = JSON.parse(fs.readFileSync(file, "utf8")) as { theme: string; statusLine: { command: string } };
    expect(merged.theme).toBe("dark");
    expect(JSON.parse(fs.readFileSync(file + ".bak-frugal", "utf8"))).toEqual(orig);
    expect(fs.existsSync(file + ".frugal-new")).toBe(false);

    // the chained status line runs both commands on the same stdin
    const line = sh(merged.statusLine.command, env, extra, JSON.stringify({ session_id: "s" }));
    expect(line).toContain("it's mine");

    const again = run(["init"], "", env, extra).stdout;
    expect(again).toContain("already set");
    expect(settingsCmd(again)).toBeUndefined();
  });

  it("works when settings.json does not exist yet", () => {
    const env = tmpEnv();
    const extra = shim(env);
    sh(settingsCmd(run(["init"], "", env, extra).stdout)!, env, extra);
    const s = JSON.parse(fs.readFileSync(path.join(env.claude, "settings.json"), "utf8")) as { statusLine: { command: string } };
    expect(s.statusLine.command).toBe("frugal statusline");
  });

  it("broken settings.json: no command, --settings fails without output", () => {
    const env = tmpEnv();
    fs.mkdirSync(env.claude, { recursive: true });
    fs.writeFileSync(path.join(env.claude, "settings.json"), "{ nope");
    expect(settingsCmd(run(["init"], "", env).stdout)).toBeUndefined();
    const r = run(["init", "--settings"], "", env);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });

  it("chainStatus quotes single quotes for the sh -c layer", () => {
    expect(chainStatus("echo 'a'")).toContain(`( echo '\\''a'\\'' )`);
  });
});
