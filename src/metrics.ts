// Append-only numeric metrics (spec §6). Never records prompt or tool content.
import * as fs from "node:fs";
import { appendPrivateFile, dataPath, readPrivateFile } from "./paths.js";

export type MetricEvent = {
  ts: number;
  /** compress: frugal changed the output. seen: a tool call frugal looked at and left alone (see `outcome`).
   *  fetch: the model called frugal_fetch for a compressed result. cost: spend sample. */
  kind: "compress" | "cost" | "seen" | "fetch";
  /** Why a call was left alone, or which route compressed it. Fixed vocabulary, never content. */
  outcome?: Outcome;
  tool?: string; // MCP tool name, e.g. mcp__jira__search (a name, not content)
  session?: string; // opaque Claude Code session id
  bytesIn?: number;
  bytesOut?: number;
  tokens?: number;
  costUsd?: number;
  durationMs?: number;
  /** Counts of what was removed or shortened (numbers only). */
  fields?: number;
  items?: number;
  strings?: number;
  localMs?: number;
};

export const OUTCOMES = [
  "lossless", // pruned noise only
  "capped", // opt-in per-item caps / size fit
  "ranked", // local relevance ranking (opt-in)
  "summarized", // local summaries, verified (opt-in)
  "repeat", // identical to an earlier result still in context
  "small", // under minBytes
  "low-gain", // saving under the threshold
  "write", // result of a create/update/delete-style tool: always exact
  "file", // file contents: always exact
  "rule-skip", // config says skip
  "paused", // frugal pause
  "over-limit", // still above Claude Code's MCP limit after cleanup
  "not-text" // no text blocks
] as const;
export type Outcome = (typeof OUTCOMES)[number];

const ALLOWED = new Set(["ts", "kind", "outcome", "tool", "session", "bytesIn", "bytesOut", "tokens", "costUsd", "durationMs", "fields", "items", "strings", "localMs"]);
const KINDS = new Set(["compress", "cost", "seen", "fetch"]);
const OUTCOME_SET = new Set<string>(OUTCOMES);
const SAFE_NAME = /^[A-Za-z0-9_.:@\-/]{1,200}$/;

export function metricsFile(): string {
  return dataPath("metrics.jsonl");
}

export function record(ev: MetricEvent): void {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ev)) {
    if (!ALLOWED.has(k) || v === undefined) continue;
    if ((k === "tool" || k === "session") && (typeof v !== "string" || !SAFE_NAME.test(v))) continue;
    if (k === "kind" && !KINDS.has(v as string)) continue;
    if (k === "outcome" && !OUTCOME_SET.has(v as string)) continue;
    if (k !== "kind" && k !== "outcome" && k !== "tool" && k !== "session" && (typeof v !== "number" || !Number.isFinite(v))) continue;
    clean[k] = v;
  }
  appendPrivateFile(metricsFile(), JSON.stringify(clean) + "\n");
}

/** record() that never throws: metrics are best-effort and must not change hook behaviour. */
export function recordSafe(ev: MetricEvent): void {
  try {
    record(ev);
  } catch {
    // best-effort
  }
}

export function readMetrics(sinceTs = 0): MetricEvent[] {
  let text: string | undefined;
  try {
    text = readPrivateFile(metricsFile());
  } catch {
    return [];
  }
  if (!text) return [];
  const out: MetricEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line) as MetricEvent;
      if (typeof e.ts === "number" && e.ts >= sinceTs) out.push(e);
    } catch {
      // skip malformed line
    }
  }
  return out;
}

/** Recent compress/fetch counts for one tool, from the tail of the metrics file (cheap enough for a hook). */
export function fetchBackRate(tool: string, sinceTs: number, tailBytes = 512 * 1024): { changed: number; fetched: number } {
  let text: string | undefined;
  try {
    const fd = fs.openSync(metricsFile(), "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - tailBytes);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { changed: 0, fetched: 0 };
  }
  let changed = 0;
  let fetched = 0;
  for (const line of text.split("\n")) {
    if (!line.includes(tool)) continue;
    try {
      const e = JSON.parse(line) as MetricEvent;
      if (e.tool !== tool || e.ts < sinceTs) continue;
      if (e.kind === "compress" && e.outcome !== "lossless" && e.outcome !== "repeat") changed++;
      else if (e.kind === "fetch") fetched++;
    } catch {
      // partial first line
    }
  }
  return { changed, fetched };
}

export function metricsSize(): number {
  try {
    return fs.statSync(metricsFile()).size;
  } catch {
    return 0;
  }
}
