// Append-only numeric metrics (spec §6). Never records prompt or tool content.
import * as fs from "node:fs";
import { appendPrivateFile, dataPath, readPrivateFile } from "./paths.js";

export type MetricEvent = {
  ts: number;
  kind: "compress" | "cost";
  tool?: string; // MCP tool name, e.g. mcp__jira__search (a name, not content)
  session?: string; // opaque Claude Code session id
  bytesIn?: number;
  bytesOut?: number;
  tokens?: number;
  costUsd?: number;
  durationMs?: number;
};

const ALLOWED = new Set(["ts", "kind", "tool", "session", "bytesIn", "bytesOut", "tokens", "costUsd", "durationMs"]);
const SAFE_NAME = /^[A-Za-z0-9_.:@\-/]{1,200}$/;

export function metricsFile(): string {
  return dataPath("metrics.jsonl");
}

export function record(ev: MetricEvent): void {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ev)) {
    if (!ALLOWED.has(k) || v === undefined) continue;
    if ((k === "tool" || k === "session") && (typeof v !== "string" || !SAFE_NAME.test(v))) continue;
    if (k !== "kind" && k !== "tool" && k !== "session" && (typeof v !== "number" || !Number.isFinite(v))) continue;
    clean[k] = v;
  }
  appendPrivateFile(metricsFile(), JSON.stringify(clean) + "\n");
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

export function metricsSize(): number {
  try {
    return fs.statSync(metricsFile()).size;
  } catch {
    return 0;
  }
}
