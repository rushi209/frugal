// PostToolUse hook: shrink MCP tool output before the paid model reads it.
// Works for every MCP transport (stdio, HTTP, wrapper-injected) because Claude Code
// hands us the result after the call. Any failure => no output => original result kept.
import * as fs from "node:fs";
import * as path from "node:path";
import type { Config } from "../config.js";
import { claudeConfigDir } from "../paths.js";
import { byteLen, capBytes, fmtKB, pruneText } from "../compress.js";
import { putOriginal, pruneStore } from "../cache.js";
import { record } from "../metrics.js";
import { redact } from "../redact.js";
import { chat, SUMMARIZE_SYSTEM } from "../ollama.js";
import { faultPoint, obj, str } from "../io.js";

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

function matchRule(cfg: Config, tool: string) {
  if (cfg.compress.tools[tool]) return cfg.compress.tools[tool];
  for (const [pat, rule] of Object.entries(cfg.compress.tools)) {
    if (pat.endsWith("*") && tool.startsWith(pat.slice(0, -1))) return rule;
  }
  return undefined;
}

export async function handleToolOutput(input: Record<string, unknown>, cfg: Config): Promise<string | undefined> {
  const started = Date.now();
  const tool = str(input.tool_name) ?? "";
  if (!tool.startsWith("mcp__")) return undefined;
  if (tool.endsWith("__frugal_fetch")) return undefined; // never compress our own escape hatch
  if (returnsFileContents(tool)) return undefined; // Claude may copy exact text from these into edits
  const rule = matchRule(cfg, tool);
  if (rule?.skip) return undefined;

  let resp = input.tool_response ?? input.tool_result;
  // Oversized results: Claude Code saves them to a file first and hands the hook a pointer.
  const spilled = typeof resp === "string" ? readSpilledOutput(resp, input) : undefined;
  if (spilled !== undefined) resp = spilled;
  const u = unpack(resp);
  if (!u) return undefined;
  const texts = u.blocks.filter(isTextBlock).map((b) => b.text);
  if (texts.length === 0) return undefined;
  const original = texts.join("\n");
  const bytesIn = byteLen(original);
  if (bytesIn <= cfg.compress.minBytes) return undefined;

  faultPoint("compress");
  const safeOriginal = redact(original);
  const opts = {
    maxBytes: cfg.compress.maxBytes,
    maxArrayItems: cfg.compress.maxArrayItems,
    denyKeys: cfg.compress.denyKeys,
    keepFields: rule?.keepFields
  };

  // Compress each text block, preserving non-text blocks (images etc.) as-is.
  const textOf = (o2: typeof opts) =>
    u.blocks
      .filter(isTextBlock)
      .map((b) => pruneText(redact(b.text), o2))
      .join("\n");
  let joined = textOf(opts);

  if (cfg.compress.summarize && cfg.compress.maxBytes > 0) {
    // Summarize when pruning alone (before fitting to size) cannot get under maxBytes.
    const full = textOf({ ...opts, maxBytes: Number.MAX_SAFE_INTEGER });
    if (byteLen(full) > cfg.compress.maxBytes) {
      const s = await chat(cfg, SUMMARIZE_SYSTEM, full.slice(0, 200_000), 15_000);
      if (s) joined = s;
    }
  }
  const finalText = capBytes(joined, cfg.compress.maxBytes);
  const bytesOut = byteLen(finalText);
  // Never inline more than Claude Code itself would: if a spilled result is still over the
  // MCP output limit after cleanup, keep Claude Code's file pointer instead.
  if (spilled !== undefined && bytesOut / 3.5 > mcpOutputTokenLimit()) return undefined;
  if (bytesOut >= bytesIn * 0.9) return undefined; // not worth it; leave untouched

  const id = putOriginal(tool, safeOriginal);
  const shortened = /…\d+ more"|…\[\+\d+ chars\]|…\[frugal: truncated\]/.test(finalText);
  const tagCount = (t: string) => (t.match(/<\/?[a-z][a-z0-9:-]*[\s>/]/gi) ?? []).length;
  const htmlConverted = tagCount(original) >= 10 && tagCount(finalText) < tagCount(original) / 2;
  const note = `[frugal: compressed ${fmtKB(bytesIn)} → ${fmtKB(bytesOut)}.${
    shortened ? " Some lists/strings are shortened (marked …); if you need every item or full text," : ""
  }${htmlConverted ? " HTML was converted to text; before editing or re-saving this content, fetch the original markup." : ""} Full output: call frugal_fetch with id "${id}"]`;

  // Single text block replaces all original text blocks (in the position of the first one).
  const out: unknown[] = [];
  let placed = false;
  for (const b of u.blocks) {
    if (isTextBlock(b)) {
      if (!placed) out.push({ type: "text", text: `${finalText}\n${note}` });
      placed = true;
    } else out.push(b);
  }

  try {
    record({ ts: Date.now(), kind: "compress", tool, bytesIn, bytesOut, durationMs: Date.now() - started });
    if (Math.random() < 0.05) pruneStore(cfg.cache.ttlHours, cfg.cache.maxMB);
  } catch {
    // metrics are best-effort
  }

  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUse", updatedMCPToolOutput: u.rebuild(out) }
  });
}
