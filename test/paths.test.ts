import { beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpEnv, type Env } from "./helpers.js";
import { appendPrivateFile, checkPerms, dataDir, ensurePrivateDir, readPrivateFile, UnsafePathError, writePrivateFile } from "../src/paths.js";

let env: Env;
beforeEach(() => {
  env = tmpEnv();
});

describe("paths (S4)", () => {
  it("creates dirs 0700 and files 0600", () => {
    const f = path.join(dataDir(), "cache", "x.json");
    writePrivateFile(f, "{}");
    appendPrivateFile(path.join(dataDir(), "metrics.jsonl"), "{}\n");
    expect(fs.statSync(dataDir()).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.dirname(f)).mode & 0o777).toBe(0o700);
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(dataDir(), "metrics.jsonl")).mode & 0o777).toBe(0o600);
    expect(checkPerms()).toEqual([]);
  });

  it("tightens loose permissions", () => {
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o755 });
    fs.chmodSync(dataDir(), 0o755);
    ensurePrivateDir(dataDir());
    expect(fs.statSync(dataDir()).mode & 0o777).toBe(0o700);
  });

  it("refuses a symlinked data dir", () => {
    fs.mkdirSync(env.data, { recursive: true });
    const target = path.join(env.home, "elsewhere");
    fs.mkdirSync(target);
    fs.symlinkSync(target, dataDir());
    expect(() => writePrivateFile(path.join(dataDir(), "a.json"), "{}")).toThrow(UnsafePathError);
    expect(fs.readdirSync(target)).toEqual([]);
  });

  it("refuses symlinked files (no write-through, no read-through)", () => {
    ensurePrivateDir(dataDir());
    const secret = path.join(env.home, "secret.txt");
    fs.writeFileSync(secret, "do not touch");
    const link = path.join(dataDir(), "metrics.jsonl");
    fs.symlinkSync(secret, link);
    expect(() => appendPrivateFile(link, "x")).toThrow();
    expect(() => writePrivateFile(link, "x")).toThrow();
    expect(() => readPrivateFile(link)).toThrow();
    expect(fs.readFileSync(secret, "utf8")).toBe("do not touch");
    expect(checkPerms().some((i) => i.includes("symlink"))).toBe(true);
  });
});
