// `frugal report`: spend per day, and every tool frugal saw: what it changed, what it left alone
// and why, and how often the model fetched the full output back.
import type { Config } from "./config.js";
import { readMetrics, type MetricEvent } from "./metrics.js";
import { dayKey, loadLedger } from "./spend.js";
import { money } from "./statusline.js";
import { fmtKB } from "./compress.js";

function table(rows: string[][]): string {
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows.map((r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!))).join("  ")).join("\n");
}

type Row = { calls: number; changed: number; inB: number; outB: number; fetched: number; skipped: Map<string, number>; changedIn: number };

/** Older versions logged Bash as "Bash.repeat" / "Bash.clean". */
function toolName(e: MetricEvent): string {
  return (e.tool ?? "?").replace(/^Bash\.(repeat|clean)$/, "Bash");
}

export function toolRows(events: MetricEvent[]): Map<string, Row> {
  const per = new Map<string, Row>();
  const get = (t: string) => {
    let r = per.get(t);
    if (!r) per.set(t, (r = { calls: 0, changed: 0, inB: 0, outB: 0, fetched: 0, skipped: new Map(), changedIn: 0 }));
    return r;
  };
  for (const e of events) {
    if (!e.tool) continue;
    const r = get(toolName(e));
    if (e.kind === "fetch") r.fetched++;
    else if (e.kind === "compress") {
      r.calls++;
      r.changed++;
      r.inB += e.bytesIn ?? 0;
      r.outB += e.bytesOut ?? 0;
      r.changedIn += e.bytesIn ?? 0;
    } else if (e.kind === "seen") {
      r.calls++;
      r.inB += e.bytesIn ?? 0;
      r.outB += e.bytesIn ?? 0; // left alone: the model saw every byte
      const why = e.outcome ?? "other";
      r.skipped.set(why, (r.skipped.get(why) ?? 0) + 1);
    }
  }
  return per;
}

const WHY: Record<string, string> = {
  "low-gain": "saving under threshold",
  small: "small",
  write: "write result (kept exact)",
  file: "file contents (kept exact)",
  "rule-skip": "skipped by config",
  paused: "paused",
  "over-limit": "over Claude Code's limit",
  "not-text": "no text"
};

export function report(cfg: Config, days: number, now = Date.now()): string {
  const out: string[] = [];
  const ledger = loadLedger();
  const rows = [["day", "spend"]];
  let total = 0;
  for (let i = days - 1; i >= 0; i--) {
    const k = dayKey(now - i * 86400_000);
    const v = ledger.days[k];
    if (v === undefined) continue;
    total += v;
    rows.push([k, money(v)]);
  }
  out.push(`Spend, last ${days} days (${cfg.currency})`);
  out.push(rows.length > 1 ? table([...rows, ["total", money(total)]]) : "(no spend recorded yet)");

  const per = toolRows(readMetrics(now - days * 86400_000));
  out.push("", "Tool output (every MCP and Bash call frugal saw)");
  if (per.size === 0) {
    out.push("(no tool calls seen yet; is the PostToolUse hook installed? run `frugal doctor`)");
    return out.join("\n");
  }
  const r = [["tool", "calls", "changed", "in", "out", "saved", "fetched back", "left alone (why)"]];
  let ti = 0;
  let to = 0;
  let fetchedTotal = 0;
  let changedTotal = 0;
  const sorted = [...per.entries()].sort((a, b) => b[1].inB - b[1].outB - (a[1].inB - a[1].outB) || b[1].inB - a[1].inB);
  for (const [tool, t] of sorted) {
    ti += t.inB;
    to += t.outB;
    fetchedTotal += t.fetched;
    changedTotal += t.changed;
    const why = [...t.skipped.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${WHY[k] ?? k}`).join(", ");
    const fb = t.changed ? `${t.fetched} (${Math.round((t.fetched / t.changed) * 100)}%)` : t.fetched ? String(t.fetched) : "";
    r.push([tool, String(t.calls), String(t.changed), fmtKB(t.inB), fmtKB(t.outB), t.inB ? `${Math.round((1 - t.outB / t.inB) * 100)}%` : "", fb, why]);
  }
  r.push(["total", "", String(changedTotal), fmtKB(ti), fmtKB(to), ti ? `${Math.round((1 - to / ti) * 100)}%` : "", String(fetchedTotal), ""]);
  out.push(table(r));
  out.push(`≈ ${Math.round((ti - to) / 4).toLocaleString("en-US")} tokens kept out of context (bytes/4 estimate; real token counts vary by content)`);
  const noisy = sorted.filter(([, t]) => t.changed >= 5 && t.fetched / t.changed > 0.3).map(([k]) => k);
  if (noisy.length)
    out.push(`! fetched back more than 30% of the time: ${noisy.join(", ")}. Those savings are partly re-spent; consider a lighter rule for them (frugal explain).`);
  return out.join("\n");
}
