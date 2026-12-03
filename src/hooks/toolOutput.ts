// PostToolUse hook: shrink MCP tool output before the paid model reads it.
// Works for every MCP transport (stdio, HTTP, wrapper-injected) because Claude Code
// hands us the result after the call. Any failure => no output => original result kept.
import * as fs from "node:fs";
import * as path from "node:path";
import type { Config } from "../config.js";
import { claudeConfigDir } from "../paths.js";
import { byteLen, capBytes, fmtKB, newStats, pruneText, type Stats } from "../compress.js";
import { putOriginal, pruneStore } from "../cache.js";
import { fetchBackRate, recordSafe, type Outcome } from "../metrics.js";
import { redact } from "../redact.js";
import { chat, SUMMARIZE_SYSTEM } from "../ollama.js";
import { faultPoint, obj, str } from "../io.js";
import { isPaused } from "../pause.js";
import { checkRepeat, contentKey } from "../seen.js";
import { routeText, type RouteStats } from "../route.js";
import { lastUserPrompt } from "../transcript.js";

type TextBlock = { type: "text"; text: string; [k: string]: unknown };

function isTextBlock(b: unknown): b is TextBlock {
  const o = obj(b);
  return !!o && o.type === "text" && typeof o.text === "string";
}

/** Find the text blocks in whatever shape Claude Code hands us, and a way to rebuild that shape. */
function unpack(resp: unknown): { blocks: unknown[]; rebuild: (b: unknown[]) => unknown } | undefined {
  if (Array.isArray(resp)) return { blocks: resp, rebuild: (b) => b };
  const o = obj(resp);
  if (o && Array.isArray(o.content)) return { blocks: o.content, rebuild: (b) => ({ ...o, content: b }) };
  if (typeof resp === "string") return { blocks: [{ type: "text", text: resp }], rebuild: (b) => (b[0] as TextBlock).text };
  return undefined;
}

/** Claude Code's MCP output limit (env MAX_MCP_OUTPUT_TOKENS, documented default 25,000). */
export function mcpOutputTokenLimit(): number {
  const n = Number.parseInt(process.env.MAX_MCP_OUTPUT_TOKENS ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 25_000;
}

const SPILL_RE = /^Error: result \([\d,]+ characters[^)]*\) exceeds maximum allowed tokens\. Output has been saved to (\/.+?)\.?\n/;
const MAX_SPILL_BYTES = 64 * 1024 * 1024;

/**
 * Claude Code (observed on 2.1.x) replaces MCP results above its token limit with
 * "Error: result (N characters …) exceeds maximum allowed tokens. Output has been saved to <path>."
 * Read that file back, but only from this session's own tool-results dir, never via symlink.
 */
export function readSpilledOutput(resp: string, input: Record<string, unknown>): string | undefined {
  const m = SPILL_RE.exec(resp);
  if (!m) return undefined;
  const file = path.resolve(m[1]!);
  const tp = str(input.transcript_path);
  const sid = str(input.session_id);
  const anchors = [path.join(claudeConfigDir(), "projects")];
  if (tp && sid && /^[A-Za-z0-9_-]{1,128}$/.test(sid)) anchors.unshift(path.join(path.dirname(path.resolve(tp)), sid, "tool-results"));
  const inside = (dir: string) => file.startsWith(dir + path.sep) && file.split(path.sep).includes("tool-results");
  if (!anchors.some(inside)) return undefined;
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.size > MAX_SPILL_BYTES) return undefined;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * MCP tools whose output is file content (filesystem servers, GitHub get_file_contents, …).
 * Claude can copy exact text from these into edits, so frugal never rewrites them.
 */
export function returnsFileContents(tool: string): boolean {
  const name = tool.split("__").pop() ?? tool;
  return /(^|_)(read|get|cat|view|open|show|download)_?(text_|media_|multiple_)?(files?|file_contents?|contents?|blob|source|raw)(_|$)/i.test(name) ||
    /^(read|cat|view)$/i.test(name);
}

const VERB_WRITE = new Set(
  "create add insert post send reply update edit patch put set delete remove archive move assign transition merge close reopen upload write comment react publish approve reject submit schedule invite cancel rename".split(" ")
);
const VERB_READ = new Set("get list search find fetch read query lookup view show describe count browse retrieve export download".split(" "));

/** Tools that change something (create/update/delete/send …). Their results are confirmations: always exact. */
export function isWriteTool(tool: string): boolean {
  const name = tool.split("__").pop() ?? tool;
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  for (const w of words) {
    if (VERB_READ.has(w)) return false;
    if (VERB_WRITE.has(w)) return true;
  }
  return false;
}

export function matchRule(cfg: Config, tool: string) {
  if (cfg.compress.tools[tool]) return cfg.compress.tools[tool];
  let best: [string, (typeof cfg.compress.tools)[string]] | undefined;
  for (const [pat, rule] of Object.entries(cfg.compress.tools)) {
    if (pat.endsWith("*") && tool.startsWith(pat.slice(0, -1)) && (!best || pat.length > best[0].length)) best = [pat, rule];
  }
  return best?.[1];
}

/** What the model asked for: the tool's own query fields plus the user's latest prompt. */
function requestText(input: Record<string, unknown>): string {
  const parts: string[] = [];
  const ti = obj(input.tool_input);
  if (ti) for (const [k, v] of Object.entries(ti)) if (typeof v === "string" && /query|jql|cql|search|text|q$|keywords|question|filter/i.test(k)) parts.push(v);
  const tp = str(input.transcript_path);
  const p = tp ? lastUserPrompt(tp) : undefined;
  if (p) parts.push(p.slice(0, 2000));
  return parts.join("\n");
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function footer(bytesIn: number, bytesOut: number, st: Stats, r: RouteStats | undefined, id: string, extra: string): string {
  const parts = [`compressed ${fmtKB(bytesIn)} → ${fmtKB(bytesOut)} (−${Math.round((1 - bytesOut / bytesIn) * 100)}%)`];
  const removed = [st.fields ? plural(st.fields, "empty/noise field") : "", st.items ? plural(st.items, "empty or extra list item") : ""].filter(Boolean);
  if (removed.length) parts.push(`removed ${removed.join(", ")}`);
  if (st.strings) parts.push(`shortened prose in ${plural(st.strings, "text")} (ids, links, dates, errors and code kept)`);
  if (r?.headlines)
    parts.push(
      `all ${r.ranked + r.headlines} items are listed in their original order: the ${r.ranked} most relevant to the request in full, the other ${r.headlines} as headlines that keep their ids, titles, status, people, dates, issue keys and links (only their prose is omitted)`
    );
  if (r?.summarized) parts.push(`${plural(r.summarized, "long item")} summarized locally (facts verified)`);
  return `[frugal: ${parts.join("; ")}.${extra} Full output: call frugal_fetch with id "${id}"]`;
}

export async function handleToolOutput(input: Record<string, unknown>, cfg: Config): Promise<string | undefined> {
  const started = Date.now();
  const tool = str(input.tool_name) ?? "";
  if (!tool.startsWith("mcp__")) return undefined;
  if (tool.endsWith("__frugal_fetch")) return undefined; // never compress our own escape hatch
  let bytesIn = 0;
  const leave = (outcome: Outcome, bytesOut?: number): undefined => {
    recordSafe({ ts: Date.now(), kind: "seen", outcome, tool, bytesIn, bytesOut: bytesOut ?? bytesIn, durationMs: Date.now() - started });
    return undefined;
  };

  let resp = input.tool_response ?? input.tool_result;
  // Oversized results: Claude Code saves them to a file first and hands the hook a pointer.
  const spilled = typeof resp === "string" ? readSpilledOutput(resp, input) : undefined;
  if (spilled !== undefined) resp = spilled;
  const u = unpack(resp);
  const texts = u ? u.blocks.filter(isTextBlock).map((b) => b.text) : [];
  const original = texts.join("\n");
  bytesIn = byteLen(original);

  if (isPaused()) return leave("paused");
  if (isWriteTool(tool)) return leave("write");
  if (returnsFileContents(tool)) return leave("file"); // Claude may copy exact text from these into edits
  const rule = matchRule(cfg, tool);
  if (rule?.skip) return leave("rule-skip");
  if (!u || texts.length === 0) return leave("not-text");
  if (bytesIn <= cfg.compress.minBytes) return leave("small");

  faultPoint("compress");
  const safeOriginal = redact(original);

  const rebuildWith = (text: string) => {
    // Single text block replaces all original text blocks (in the position of the first one).
    const out: unknown[] = [];
    let placed = false;
    for (const b of u.blocks) {
      if (isTextBlock(b)) {
        if (!placed) out.push({ type: "text", text });
        placed = true;
      } else out.push(b);
    }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedMCPToolOutput: u.rebuild(out) } });
  };

  // ---- identical result already in context this session: pointer instead of a second copy ----
  if (cfg.compress.dedupe) {
    const prev = checkRepeat("mcp", str(input.session_id), str(input.transcript_path), contentKey(tool, original), tool, cfg.bash.maxAgeMinutes * 60_000);
    if (prev) {
      const id = putOriginal(tool, safeOriginal);
      const stub = `[frugal: identical to an earlier ${tool.split("__").pop()} result in this session (${fmtKB(bytesIn)}), which is still above in context; refer to it. Full output: call frugal_fetch with id "${id}"]`;
      recordSafe({ ts: Date.now(), kind: "compress", outcome: "repeat", tool, bytesIn, bytesOut: byteLen(stub), durationMs: Date.now() - started });
      return rebuildWith(stub);
    }
  }

  // Round-trip budget: if the model keeps fetching this tool's full output back, the lossy rule
  // costs more than it saves. Fall back to lossless pruning for it (and say so in the footer).
  let relaxed = false;
  if (rule && (rule.itemMaxChars || rule.maxItems || rule.route)) {
    const fb = fetchBackRate(tool, Date.now() - 7 * 86400_000);
    relaxed = fb.changed >= 5 && fb.fetched / fb.changed > 0.3;
  }
  const lossy = relaxed ? undefined : rule;

  const stats = newStats();
  const opts = {
    maxBytes: cfg.compress.maxBytes,
    maxArrayItems: lossy?.maxItems ?? cfg.compress.maxArrayItems,
    denyKeys: cfg.compress.denyKeys,
    keepFields: rule?.keepFields,
    itemMaxChars: lossy?.itemMaxChars ?? 0
  };

  // Compress each text block, preserving non-text blocks (images etc.) as-is.
  const textOf = (o2: typeof opts, st?: Stats) =>
    u.blocks
      .filter(isTextBlock)
      .map((b) => pruneText(redact(b.text), { ...o2, stats: st }))
      .join("\n");
  let joined = textOf(opts, stats);

  if (cfg.compress.summarize && cfg.compress.maxBytes > 0) {
    // Summarize when pruning alone (before fitting to size) cannot get under maxBytes.
    const full = textOf({ ...opts, maxBytes: Number.MAX_SAFE_INTEGER });
    if (byteLen(full) > cfg.compress.maxBytes) {
      const s = await chat(cfg, SUMMARIZE_SYSTEM, full.slice(0, 200_000), 15_000);
      if (s) joined = s;
    }
  }

  // ---- local-model routing (opt-in per tool) ----
  let routed: RouteStats | undefined;
  if (lossy?.route && cfg.ollama.enabled) {
    const r = await routeText(joined, lossy.route, redact(requestText(input)), cfg, started + cfg.routing.budgetMs);
    if (r) {
      joined = r.text;
      routed = r.stats;
    }
  }

  const finalText = capBytes(joined, cfg.compress.maxBytes);
  const bytesOut = byteLen(finalText);
  // Never inline more than Claude Code itself would: if a spilled result is still over the
  // MCP output limit after cleanup, keep Claude Code's file pointer instead.
  if (spilled !== undefined && bytesOut / 3.5 > mcpOutputTokenLimit()) return leave("over-limit", bytesOut);
  const saved = bytesIn - bytesOut - 260; // the footer costs bytes too
  const worth = saved > 0 && (saved >= (bytesIn * cfg.compress.minSavingPct) / 100 || saved >= cfg.compress.minSavingBytes);
  if (!worth) return leave("low-gain", bytesOut); // not worth it; leave untouched

  const id = putOriginal(tool, safeOriginal);
  const shortened = stats.strings > 0 || /…\d+ more"|…\[\+\d+ chars\]|…\[frugal: truncated\]/.test(finalText);
  const tagCount = (t: string) => (t.match(/<\/?[a-z][a-z0-9:-]*[\s>/]/gi) ?? []).length;
  const htmlConverted = tagCount(original) >= 10 && tagCount(finalText) < tagCount(original) / 2;
  const extra = `${relaxed ? " (This tool's lossy rule is paused: its output was fetched back over 30% of the time this week.)" : ""}${shortened ? " Some content is shortened (marked …); if you need every item or the full text," : ""}${
    routed && !shortened ? " Fetch the original only if you need the full prose of a headline item." : ""
  }${
    htmlConverted ? " HTML was converted to text; before editing or re-saving this content, fetch the original markup." : ""
  }`;
  const note = footer(bytesIn, bytesOut, stats, routed, id, extra);

  const outcome: Outcome = routed?.summarized ? "summarized" : routed?.headlines ? "ranked" : shortened ? "capped" : "lossless";
  recordSafe({
    ts: Date.now(),
    kind: "compress",
    outcome,
    tool,
    bytesIn,
    bytesOut,
    durationMs: Date.now() - started,
    fields: stats.fields,
    items: stats.items,
    strings: stats.strings,
    localMs: routed?.localMs
  });
  try {
    if (Math.random() < 0.05) pruneStore(cfg.cache.ttlHours, cfg.cache.maxMB);
  } catch {
    // best-effort
  }
  return rebuildWith(`${finalText}\n${note}`);
}
