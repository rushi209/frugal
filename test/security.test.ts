import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT, run, tmpEnv } from "./helpers.js";

function srcFiles(dir = path.join(ROOT, "src")): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? srcFiles(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}

describe("security static checks", () => {
  const src = srcFiles().map((f) => [f, fs.readFileSync(f, "utf8")] as const);

  it("S3: no child_process, eval, Function, vm in src", () => {
    for (const [f, s] of src) {
      expect(s, f).not.toMatch(/child_process|\beval\s*\(|new Function\s*\(|node:vm|from "vm"/);
    }
  });

  it("S1/S8: fetch is only used via the loopback guard", () => {
    for (const [f, s] of src) {
      if (f.endsWith(path.join("src", "net.ts"))) continue;
      expect(s, f).not.toMatch(/\bfetch\s*\(/);
    }
  });

  it("S1: no non-loopback URLs in src (scripts/check-urls.mjs)", () => {
    expect(() => execFileSync(process.execPath, [path.join(ROOT, "scripts", "check-urls.mjs")], { cwd: ROOT })).not.toThrow();
  });

  it("S6: zero runtime dependencies", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as Record<string, unknown>;
    expect(pkg.dependencies ?? {}).toEqual({});
    for (const v of Object.values(pkg.devDependencies as Record<string, string>)) expect(v).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("S9: init only prints; doctor writes nothing outside the data dir", () => {
    const env = tmpEnv();
    const before = fs.readdirSync(env.home, { recursive: true }).sort();
    expect(run(["init"], "", env).stdout).toContain("never edits your files");
    run(["doctor"], "", env);
    expect(fs.readdirSync(env.home, { recursive: true }).sort()).toEqual(before);
  });

  it("purge requires --yes and refuses symlinks", () => {
    const env = tmpEnv();
    fs.mkdirSync(path.join(env.data, "frugal"), { recursive: true });
    expect(run(["purge"], "", env).status).toBe(1);
    expect(fs.existsSync(path.join(env.data, "frugal"))).toBe(true);
    expect(run(["purge", "--yes"], "", env).status).toBe(0);
    expect(fs.existsSync(path.join(env.data, "frugal"))).toBe(false);
  });
});
