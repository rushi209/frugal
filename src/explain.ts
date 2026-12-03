// `frugal explain`: dry run. Shows what frugal would do to one tool result, stage by stage,
// without changing anything. Input: a file (raw text, an MCP content array, or a hook payload),
// stdin, or a cached original via --id.
import * as fs from "node:fs";
import type { Config } from "./config.js";
import { byteLen, capBytes, fmtKB, newStats, pruneText, type Stats } from "./compress.js";
import { getOriginal } from "./cache.js";
import { isWriteTool, matchRule, returnsFileContents } from "./hooks/toolOutput.js";
import { routeText } from "./route.js";
import { redact } from "./redact.js";

export type ExplainOpts = { file?: string; id?: string; tool?: string; query?: string; local?: boolean; print?: boolean; stdin?: string };

/** Accept raw text, an MCP content array, {content:[...]}, or a PostToolUse hook payload. */
export function textFromInput(raw: string): { text: string; tool?: string } {
  const t = raw.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return { text: raw };
  try {
    const v: unknown = JSON.parse(t);
    const o = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    const tool = typeof o?.tool_name === "string" ? o.tool_name : undefined;
    const resp = o && ("tool_response" in o || "tool_result" in o) ? (o.tool_response ?? o.tool_result) : v;
    if (typeof resp === "string") return { text: resp, tool };
    const blocks = Array.isArray(resp) ? resp : Array.isArray((resp as { content?: unknown })?.content) ? (resp as { content: unknown[] }).content : undefined;
    if (blocks && blocks.every((b) => typeof b === "object" && b !== null && "type" in b)) {
      const texts = blocks.filter((b) => (b as { type: string }).type === "text").map((b) => (b as { text: string }).text);
      if (texts.length) return { text: texts.join("\n"), tool };
    }
  } catch {
    // plain text that happens to start with { or [
  }
  return { text: raw };
}

function describe(st: Stats): string {
  const p: string[] = [];
  if (st.fields) p.push(`${st.fields} fields removed`);
  if (st.items) p.push(`${st.items} list items removed`);
  if (st.strings) p.push(`${st.strings} texts shortened`);
  return p.join(", ") || "nothing removed";
}

export async function explain(cfg: Config, o: ExplainOpts): Promise<string> {
  let raw: string;
  let tool = o.tool;
  if (o.id) {
    const e = getOriginal(o.id.trim().toLowerCase());
    if (!e) throw new Error(`no cached output for id ${o.id}`);
    raw = e.text;
    tool ??= e.tool;
  } else if (o.file && o.file !== "-") raw = fs.readFileSync(o.file, "utf8");
  else raw = o.stdin ?? "";
  const parsed = textFromInput(raw);
  tool ??= parsed.tool ?? "mcp__unknown__tool";
  const text = redact(parsed.text);
  const bytesIn = byteLen(text);
  const L: string[] = [`frugal explain: ${tool}, ${fmtKB(bytesIn)} in (dry run, nothing is changed)`, ""];

  if (isWriteTool(tool)) L.push("! write tool (create/update/delete/send …): the hook always leaves its result exact.");
  if (returnsFileContents(tool)) L.push("! file-contents tool: the hook always leaves its result exact.");
  if (bytesIn <= cfg.compress.minBytes) L.push(`! ${fmtKB(bytesIn)} is under compress.minBytes (${fmtKB(cfg.compress.minBytes)}): the hook leaves it alone.`);

  const rule = matchRule(cfg, tool);
  const rows: string[][] = [["stage", "bytes", "saved", "what changed"]];
  const row = (name: string, out: string, what: string) =>
    rows.push([name, fmtKB(byteLen(out)), `${Math.round((1 - byteLen(out) / bytesIn) * 100)}%`, what]);

  const s1 = newStats();
  const lossless = pruneText(text, { maxBytes: 0, maxArrayItems: 0, denyKeys: cfg.compress.denyKeys, keepFields: rule?.keepFields, stats: s1 });
  row("1 rules, lossless", lossless, describe(s1));

  const s2 = newStats();
  const itemMax = rule?.itemMaxChars ?? 0;
  const maxItems = rule?.maxItems ?? cfg.compress.maxArrayItems;
  let final = lossless;
  if (itemMax || maxItems || cfg.compress.maxBytes) {
    final = capBytes(pruneText(text, { maxBytes: cfg.compress.maxBytes, maxArrayItems: maxItems, denyKeys: cfg.compress.denyKeys, keepFields: rule?.keepFields, itemMaxChars: itemMax, stats: s2 }), cfg.compress.maxBytes);
    row("2 caps (your config)", final, describe(s2));
  } else rows.push(["2 caps (your config)", "-", "", "none configured (itemMaxChars / maxItems / maxBytes)"]);

  const mode = rule?.route ?? (o.local ? "both" : undefined);
  if (mode) {
    if (!cfg.ollama.enabled) rows.push(["3 local model", "-", "", "ollama.enabled is false"]);
    else {
      const r = await routeText(final, mode, redact(o.query ?? ""), cfg, Date.now() + cfg.routing.budgetMs);
      if (r) {
        final = r.text;
        row(`3 local (${mode})`, final, `${r.stats.ranked ? `${r.stats.ranked} in full, ${r.stats.headlines} headlines; ` : ""}${r.stats.summarized} summarized, ${r.stats.rejected} summaries rejected by fact check; ${(r.stats.localMs / 1000).toFixed(1)}s`);
      } else rows.push([`3 local (${mode})`, "-", "", o.query || mode === "summarize" ? "no change (model unavailable, nothing long enough, or over time budget)" : "no change: pass --query \"what you asked\" to rank by relevance"]);
    }
  } else rows.push(["3 local model", "-", "", "off for this tool (set route, or try --local --query \"...\")"]);

  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  L.push(...rows.map((r) => r.map((c, i) => (i === 3 ? c : c.padEnd(w[i]!))).join("  ")));
  const saved = bytesIn - byteLen(final);
  const worth = saved > 0 && (saved >= (bytesIn * cfg.compress.minSavingPct) / 100 || saved >= cfg.compress.minSavingBytes);
  L.push("", worth ? `The hook would replace this result (${fmtKB(bytesIn)} → ${fmtKB(byteLen(final))}).` : `The hook would leave this result alone: saving is under ${cfg.compress.minSavingPct}% and under ${fmtKB(cfg.compress.minSavingBytes)}.`);
  if (o.print) L.push("", "---- output ----", final);
  else L.push("Add --print to see the output.");
  return L.join("\n");
}
