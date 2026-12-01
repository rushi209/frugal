// XDG paths, strict permissions (0700 dirs / 0600 files) and symlink refusal (S4).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

export function dataDir(): string {
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(base, "frugal");
}

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "frugal");
}

export function configPath(): string {
  return path.join(configDir(), "config.json");
}

/** Claude Code's config root. Wrappers may move it with CLAUDE_CONFIG_DIR. */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

export class UnsafePathError extends Error {}

function refuseSymlink(p: string): fs.Stats | undefined {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  if (st.isSymbolicLink()) throw new UnsafePathError(`refusing symlink: ${p}`);
  return st;
}

/** Create (if needed) a private directory inside the data dir. Refuses symlinks, tightens perms. */
export function ensurePrivateDir(dir: string): string {
  const root = dataDir();
  const rel = path.relative(root, dir);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new UnsafePathError(`outside data dir: ${dir}`);
  const parts = [root, ...rel.split(path.sep).filter(Boolean).map((_, i, a) => path.join(root, ...a.slice(0, i + 1)))];
  for (const p of parts) {
    const st = refuseSymlink(p);
    if (!st) {
      fs.mkdirSync(p, { recursive: true, mode: DIR_MODE });
      fs.chmodSync(p, DIR_MODE);
    } else {
      if (!st.isDirectory()) throw new UnsafePathError(`not a directory: ${p}`);
      if ((st.mode & 0o777) !== DIR_MODE) fs.chmodSync(p, DIR_MODE);
    }
  }
  return dir;
}

export function dataPath(...segs: string[]): string {
  return path.join(dataDir(), ...segs);
}

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** Atomic private write: temp file (O_EXCL|O_NOFOLLOW, 0600) then rename. */
export function writePrivateFile(file: string, data: string | Buffer): void {
  ensurePrivateDir(path.dirname(file));
  refuseSymlink(file);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW, FILE_MODE);
  try {
    fs.writeSync(fd, typeof data === "string" ? Buffer.from(data, "utf8") : data);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function appendPrivateFile(file: string, data: string): void {
  ensurePrivateDir(path.dirname(file));
  refuseSymlink(file);
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | O_NOFOLLOW, FILE_MODE);
  try {
    fs.fchmodSync(fd, FILE_MODE);
    fs.writeSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}

/** Read a file from the data dir; returns undefined if missing. Refuses symlinks. */
export function readPrivateFile(file: string): string | undefined {
  if (!refuseSymlink(file)) return undefined;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export function readPrivateJson<T>(file: string): T | undefined {
  const s = readPrivateFile(file);
  if (s === undefined) return undefined;
  try {
    return JSON.parse(s) as T;
  } catch {
    return undefined;
  }
}

/** Report perms problems for doctor. */
export function checkPerms(): string[] {
  const issues: string[] = [];
  const root = dataDir();
  const walk = (p: string): void => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      issues.push(`symlink in data dir: ${p}`);
      return;
    }
    const mode = st.mode & 0o777;
    if (st.isDirectory()) {
      if (mode !== DIR_MODE) issues.push(`dir ${p} has mode ${mode.toString(8)}, want 700`);
      for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    } else if (mode !== FILE_MODE) {
      issues.push(`file ${p} has mode ${mode.toString(8)}, want 600`);
    }
  };
  walk(root);
  return issues;
}
