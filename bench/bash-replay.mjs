// Replay Bash outputs from local Claude Code transcripts through frugal's Bash logic and
// report how much would have been saved. Reads only local files; prints aggregates only.
// Usage: node bench/bash-replay.mjs
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { cleanTerminalText, isFileRead } from "../dist/hooks/bashOutput.js";

const root = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude"), "projects");
const files = [];
for (const d of fs.readdirSync(root)) {
  if (d.includes("frugal-ab-") || d.includes("scratchpad")) continue;
  const p = path.join(root, d);
  for (const f of fs.readdirSync(p)) if (f.endsWith(".jsonl")) files.push(path.join(p, f));
}
const MIN = 1024;
const AGE = 60 * 60_000;
const t = { total: 0, considered: 0, repeat: 0, cleanIn: 0, cleanOut: 0, calls: 0, repeatCalls: 0, cleanCalls: 0, fileReadBytes: 0 };
const blen = (s) => Buffer.byteLength(s);
for (const f of files) {
  const cmdOf = new Map();
  let seen = new Map();
  for (const line of fs.readFileSync(f, "utf8").split("\n")) {
    if (line.includes("compact_boundary") || line.includes("Old tool result content cleared")) seen = new Map();
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const c = e?.message?.content;
    if (!Array.isArray(c)) continue;
    const ts = Date.parse(e.timestamp ?? "") || 0;
    for (const b of c) {
      if (b?.type === "tool_use" && b.name === "Bash") cmdOf.set(b.id, String(b.input?.command ?? ""));
      else if (b?.type === "tool_result" && cmdOf.has(b.tool_use_id) && !b.is_error) {
        const out = typeof b.content === "string" ? b.content : (b.content ?? []).map((x) => x?.text ?? "").join("");
        const n = blen(out);
        t.total += n;
        t.calls++;
        if (n < MIN) continue;
        t.considered += n;
        const cmd = cmdOf.get(b.tool_use_id);
        const key = createHash("sha256").update(out).digest("hex");
        const prev = seen.get(key);
        if (prev !== undefined && ts - prev <= AGE) {
          t.repeat += n - 160; // stub is ~160 bytes
          t.repeatCalls++;
          continue;
        }
        seen.set(key, ts);
        if (isFileRead(cmd)) {
          t.fileReadBytes += n;
          continue;
        }
        const cl = cleanTerminalText(out);
        if (blen(cl) <= n * 0.9) {
          t.cleanIn += n;
          t.cleanOut += blen(cl);
          t.cleanCalls++;
        }
      }
    }
  }
}
const pct = (a) => ((a / t.total) * 100).toFixed(1) + "%";
console.log(`${files.length} sessions, ${t.calls} Bash results, ${(t.total / 1e6).toFixed(1)}MB of Bash output`);
console.log(`repeat-skip:   ${t.repeatCalls} results, saves ${(t.repeat / 1e6).toFixed(2)}MB (${pct(t.repeat)})`);
console.log(`light cleanup: ${t.cleanCalls} results, saves ${((t.cleanIn - t.cleanOut) / 1e6).toFixed(2)}MB (${pct(t.cleanIn - t.cleanOut)})`);
console.log(`total saved:   ${pct(t.repeat + t.cleanIn - t.cleanOut)} of Bash output; file-read output left untouched: ${(t.fileReadBytes / 1e6).toFixed(1)}MB`);
