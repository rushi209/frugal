import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const CLI = path.join(ROOT, "dist", "cli.js");
export const FIX = path.join(ROOT, "test", "fixtures");

export function fixture(name: string): string {
  return fs.readFileSync(path.join(FIX, name), "utf8");
}

export type Env = { home: string; data: string; config: string; claude: string; vars: Record<string, string> };

/** Fresh isolated dirs; also points process.env at them for in-process tests. */
export function tmpEnv(config?: object): Env {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "frugal-test-"));
  const e: Env = {
    home,
    data: path.join(home, "data"),
    config: path.join(home, "config"),
    claude: path.join(home, "claude"),
    vars: {}
  };
  e.vars = { XDG_DATA_HOME: e.data, XDG_CONFIG_HOME: e.config, CLAUDE_CONFIG_DIR: e.claude, HOME: home };
  Object.assign(process.env, e.vars);
  const cfg = config ?? { ollama: { enabled: false } };
  fs.mkdirSync(path.join(e.config, "frugal"), { recursive: true });
  fs.writeFileSync(path.join(e.config, "frugal", "config.json"), JSON.stringify(cfg));
  return e;
}

export function run(args: string[], stdin: string, env: Env, extra: Record<string, string> = {}): SpawnSyncReturns<string> & { ms: number } {
  const t = performance.now();
  const r = spawnSync(process.execPath, [CLI, ...args], {
    input: stdin,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env.vars, ...extra },
    timeout: 30000
  });
  return Object.assign(r, { ms: performance.now() - t });
}
