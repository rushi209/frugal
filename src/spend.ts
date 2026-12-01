// Spend ledger. Claude Code reports a *cumulative* per-session cost on every
// status line refresh, so we store the last value per session and add only deltas.
import { dataPath, readPrivateJson, writePrivateFile } from "./paths.js";
import { record } from "./metrics.js";
import type { CostState } from "./transcript.js";

/** transcripts: per-file incremental state (main transcript + subagent transcripts). */
export type SessionSpend = { usd: number; updated: number; transcripts?: Record<string, CostState> };
export type Ledger = { v: 1; sessions: Record<string, SessionSpend>; days: Record<string, number> };

const KEEP_SESSION_MS = 45 * 24 * 3600_000;

export function ledgerFile(): string {
  return dataPath("spend.json");
}

export function loadLedger(): Ledger {
  const l = readPrivateJson<Ledger>(ledgerFile());
  if (!l || l.v !== 1 || typeof l.sessions !== "object" || typeof l.days !== "object") return { v: 1, sessions: {}, days: {} };
  return l;
}

export function saveLedger(l: Ledger, now = Date.now()): void {
  for (const [id, s] of Object.entries(l.sessions)) if (now - s.updated > KEEP_SESSION_MS) delete l.sessions[id];
  writePrivateFile(ledgerFile(), JSON.stringify(l));
}

export function dayKey(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Apply a new cumulative session total. Returns the delta added (>= 0). */
export function applySessionTotal(l: Ledger, session: string, totalUsd: number, now = Date.now(), tokens?: number): number {
  const prev = l.sessions[session];
  const before = prev?.usd ?? 0;
  const delta = totalUsd - before;
  l.sessions[session] = { ...(prev ?? {}), usd: Math.max(totalUsd, 0), updated: now };
  if (delta <= 0 || !Number.isFinite(delta)) return 0;
  const k = dayKey(now);
  l.days[k] = (l.days[k] ?? 0) + delta;
  try {
    record({ ts: now, kind: "cost", session, costUsd: delta, tokens });
  } catch {
    // best-effort
  }
  return delta;
}

export function totals(l: Ledger, now = Date.now()): { today: number; month: number } {
  const today = dayKey(now);
  const month = today.slice(0, 7);
  let m = 0;
  for (const [k, v] of Object.entries(l.days)) if (k.startsWith(month)) m += v;
  return { today: l.days[today] ?? 0, month: m };
}
