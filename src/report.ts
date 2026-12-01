// `frugal report`: spend per day and bytes saved per MCP tool.
import type { Config } from "./config.js";
import { readMetrics } from "./metrics.js";
import { dayKey, loadLedger } from "./spend.js";
import { money } from "./statusline.js";
import { fmtKB } from "./compress.js";

function table(rows: string[][]): string {
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows.map((r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!))).join("  ")).join("\n");
}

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

  const since = now - days * 86400_000;
  const per = new Map<string, { calls: number; inB: number; outB: number }>();
  for (const e of readMetrics(since)) {
    if (e.kind !== "compress" || !e.tool) continue;
    const t = per.get(e.tool) ?? { calls: 0, inB: 0, outB: 0 };
    t.calls++;
    t.inB += e.bytesIn ?? 0;
    t.outB += e.bytesOut ?? 0;
    per.set(e.tool, t);
  }
  out.push("", "MCP output compression");
  if (per.size === 0) out.push("(no compressed tool calls yet)");
  else {
    const r = [["tool", "calls", "in", "out", "saved"]];
    let ti = 0;
    let to = 0;
    for (const [tool, t] of [...per.entries()].sort((a, b) => b[1].inB - b[1].outB - (a[1].inB - a[1].outB))) {
      ti += t.inB;
      to += t.outB;
      r.push([tool, String(t.calls), fmtKB(t.inB), fmtKB(t.outB), `${Math.round((1 - t.outB / t.inB) * 100)}%`]);
    }
    r.push(["total", "", fmtKB(ti), fmtKB(to), `${Math.round((1 - to / ti) * 100)}%`]);
    out.push(table(r));
    out.push(`≈ ${Math.round((ti - to) / 4).toLocaleString("en-US")} tokens kept out of context (bytes/4 estimate)`);
  }
  return out.join("\n");
}
