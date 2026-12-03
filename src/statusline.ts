// `frugal statusline`: spend meter. Reads Claude Code's status line JSON from stdin.
// Documented fields used (all optional): session_id, transcript_path, model.id,
// cost.total_cost_usd, context_window.current_usage.*, context_window.used_percentage,
// context_window.context_window_size.
import { isPaused } from "./pause.js";
import type { Config } from "./config.js";
import { priceFor } from "./config.js";
import { applySessionTotal, loadLedger, saveLedger, totals } from "./spend.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { accumulateCost, contextTokens, emptyCostState, lastContextTokens, type CostState, type Usage } from "./transcript.js";

/** The session transcript plus any subagent transcripts Claude Code wrote next to it. */
export function transcriptFiles(transcript: string, session: string): string[] {
  const files = [transcript];
  const subDir = path.join(path.dirname(transcript), session, "subagents");
  try {
    for (const n of fs.readdirSync(subDir)) if (n.endsWith(".jsonl")) files.push(path.join(subDir, n));
  } catch {
    // no subagents
  }
  return files;
}
import { faultPoint, num, obj, str } from "./io.js";

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function money(n: number): string {
  if (n >= 100) return `$${Math.round(n)}`;
  return `$${n.toFixed(2)}`;
}

export function ktok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

function color(pct: number, s: string, useColor: boolean): string {
  if (!useColor) return s;
  if (pct >= 90) return `\u001b[31m${s}\u001b[0m`;
  if (pct >= 70) return `\u001b[33m${s}\u001b[0m`;
  return s;
}

export function contextFromInput(input: Record<string, unknown>): number | undefined {
  const cw = obj(input.context_window);
  const cu = obj(cw?.current_usage);
  if (cu) {
    const u: Usage = {
      input: num(cu.input_tokens) ?? 0,
      output: 0,
      cacheRead: num(cu.cache_read_input_tokens) ?? 0,
      cacheWrite: num(cu.cache_creation_input_tokens) ?? 0
    };
    const t = contextTokens(u);
    if (t > 0) return t;
  }
  const pct = num(cw?.used_percentage);
  const size = num(cw?.context_window_size);
  if (pct !== undefined && size) return Math.round((pct / 100) * size);
  return undefined;
}

export function priceUsage(cfg: Config) {
  return (model: string | undefined, u: Usage): number => {
    const p = priceFor(cfg, model);
    return (
      (u.input * p.inputPerMTok + u.output * p.outputPerMTok + u.cacheRead * p.cacheReadPerMTok + u.cacheWrite * p.cacheWritePerMTok) /
      1_000_000
    );
  };
}

export function renderStatus(input: Record<string, unknown>, cfg: Config, now = Date.now(), useColor = true): string {
  faultPoint("statusline");
  const session = str(input.session_id);
  const transcript = str(input.transcript_path);
  const ledger = loadLedger();
  let costKnown = false;

  if (session && SESSION_RE.test(session)) {
    const costField = num(obj(input.cost)?.total_cost_usd);
    if (costField !== undefined && cfg.costSource !== "transcript") {
      applySessionTotal(ledger, session, costField, now);
      costKnown = true;
    } else if (transcript && cfg.costSource !== "statusline") {
      // Main transcript plus subagent transcripts (<session>/subagents/*.jsonl): subagents cost money too.
      const prevStates = ledger.sessions[session]?.transcripts ?? {};
      const nextStates: Record<string, CostState> = {};
      let total = 0;
      let tokenDelta = 0;
      for (const f of transcriptFiles(transcript, session)) {
        const key = path.basename(f);
        const prev = prevStates[key] ?? emptyCostState();
        const next = accumulateCost(f, prev, priceUsage(cfg));
        nextStates[key] = next;
        total += next.total;
        tokenDelta += next.tokens - prev.tokens;
      }
      applySessionTotal(ledger, session, total, now, tokenDelta);
      ledger.sessions[session]!.transcripts = nextStates;
      costKnown = total > 0;
    }
    saveLedger(ledger, now);
  }

  const t = totals(ledger, now);
  const parts: string[] = [];
  if (costKnown || t.month > 0) {
    parts.push(`${money(t.today)} today`);
    if (cfg.monthlyCap > 0) {
      const pct = Math.round((t.month / cfg.monthlyCap) * 100);
      parts.push(color(pct, `${money(t.month)}/${money(cfg.monthlyCap)} month (${pct}%)`, useColor));
    } else {
      parts.push(`${money(t.month)} month`);
    }
  }
  const ctx = contextFromInput(input) ?? (transcript ? lastContextTokens(transcript) : undefined);
  if (ctx !== undefined) {
    const s = `ctx ${ktok(ctx)}`;
    parts.push(ctx >= cfg.contextWarnTokens ? color(95, s, useColor) : s);
  }
  if (parts.length === 0) return "frugal ▸ waiting for usage";
  if (isPaused(now)) parts.push("paused");
  return `frugal ▸ ${parts.join(" · ")}`;
}
