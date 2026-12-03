// Per-session "already shown" store shared by the Bash and MCP repeat-skip.
// A repeat is only replaced by a pointer while the earlier result is still in context:
// not after compaction, not after Claude Code cleared old tool results, not after maxAge.
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { dataPath, readPrivateJson, writePrivateFile } from "./paths.js";

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_SEEN = 300;
const CLEARED_MARKERS = ["compact_boundary", "Old tool result content cleared"];

export type Seen = { label: string; ts: number; at: number };
type State = { v: 1; seen: Record<string, Seen> };

/** Was the transcript compacted, or were old tool results cleared, after byte offset `at`? */
export function contextChangedSince(transcript: string | undefined, at: number): boolean {
  if (!transcript) return true;
  let fd: number;
  try {
    fd = fs.openSync(transcript, "r");
  } catch {
    return true;
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < at) return true; // rewritten
    const len = Math.min(size - at, 64 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, at);
    const s = buf.toString("utf8");
    return CLEARED_MARKERS.some((m) => s.includes(m));
  } finally {
    fs.closeSync(fd);
  }
}

export function transcriptSize(transcript: string | undefined): number {
  try {
    return transcript ? fs.statSync(transcript).size : 0;
  } catch {
    return 0;
  }
}

export function contentKey(...parts: string[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(p).update("\u0000");
  return h.digest("hex");
}

/**
 * Look up `key` for this session. Returns the earlier entry if it is still in context;
 * otherwise remembers this one (with `label`) and returns undefined.
 */
export function checkRepeat(
  store: string,
  session: string | undefined,
  transcript: string | undefined,
  key: string,
  label: string,
  maxAgeMs: number,
  now = Date.now()
): Seen | undefined {
  if (!session || !SESSION_RE.test(session)) return undefined;
  const file = path.join(dataPath("sessions"), `${session}.${store}.json`);
  const st = readPrivateJson<State>(file);
  const state: State = st && st.v === 1 && typeof st.seen === "object" ? st : { v: 1, seen: {} };
  const prev = state.seen[key];
  if (prev && now - prev.ts <= maxAgeMs && !contextChangedSince(transcript, prev.at)) return prev;
  state.seen[key] = { label, ts: now, at: transcriptSize(transcript) };
  const keys = Object.keys(state.seen);
  if (keys.length > MAX_SEEN) for (const k of keys.slice(0, keys.length - MAX_SEEN)) delete state.seen[k];
  writePrivateFile(file, JSON.stringify(state));
  return undefined;
}
