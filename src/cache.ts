// Original tool outputs for frugal_fetch, plus TTL/size pruning (spec §6).
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { dataPath, ensurePrivateDir, readPrivateJson, writePrivateFile } from "./paths.js";

export type CacheEntry = { v: 1; ts: number; tool: string; text: string };

const ID_RE = /^[0-9a-f]{64}$/;

export function cacheDir(): string {
  return dataPath("cache");
}

export function putOriginal(tool: string, text: string): string {
  const id = createHash("sha256").update(text).digest("hex");
  const entry: CacheEntry = { v: 1, ts: Date.now(), tool, text };
  ensurePrivateDir(cacheDir());
  writePrivateFile(path.join(cacheDir(), `${id}.json`), JSON.stringify(entry));
  return id;
}

export function getOriginal(id: string): CacheEntry | undefined {
  if (!ID_RE.test(id)) return undefined;
  const e = readPrivateJson<CacheEntry>(path.join(cacheDir(), `${id}.json`));
  return e && typeof e.text === "string" ? e : undefined;
}

/** Delete entries older than the TTL, then oldest-first until under maxMB. Also expires session files. */
export function pruneStore(ttlHours: number, maxMB: number, now = Date.now()): { removed: number } {
  let removed = 0;
  const ttlMs = ttlHours * 3600_000;
  for (const sub of ["cache", "sessions", "handoffs"]) {
    const dir = dataPath(sub);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const files: { p: string; mtime: number; size: number }[] = [];
    for (const n of names) {
      const p = path.join(dir, n);
      const st = fs.lstatSync(p);
      if (!st.isFile()) continue;
      if (now - st.mtimeMs > ttlMs) {
        fs.rmSync(p, { force: true });
        removed++;
      } else files.push({ p, mtime: st.mtimeMs, size: st.size });
    }
    if (sub === "cache") {
      let total = files.reduce((a, f) => a + f.size, 0);
      const cap = maxMB * 1024 * 1024;
      files.sort((a, b) => a.mtime - b.mtime);
      for (const f of files) {
        if (total <= cap) break;
        fs.rmSync(f.p, { force: true });
        total -= f.size;
        removed++;
      }
    }
  }
  return { removed };
}

export function sliceText(text: string, offset: number, limit: number): { chunk: string; next?: number; total: number } {
  const total = text.length;
  const start = Math.max(0, Math.min(offset, total));
  const end = Math.min(total, start + limit);
  return { chunk: text.slice(start, end), next: end < total ? end : undefined, total };
}
