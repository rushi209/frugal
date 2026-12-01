// PostToolUse hook: shrink MCP tool output before the paid model reads it.
// Works for every MCP transport (stdio, HTTP, wrapper-injected) because Claude Code
// hands us the result after the call. Any failure => no output => original result kept.
import type { Config } from "../config.js";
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
  const rule = matchRule(cfg, tool);
  if (rule?.skip) return undefined;

  const resp = input.tool_response ?? input.tool_result;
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
  const pruned = u.blocks.map((b) => (isTextBlock(b) ? { ...b, text: pruneText(redact(b.text), opts) } : b));
  let joined = pruned.filter(isTextBlock).map((b) => b.text).join("\n");

  if (cfg.compress.summarize && byteLen(joined) > cfg.compress.maxBytes) {
    const s = await chat(cfg, SUMMARIZE_SYSTEM, joined.slice(0, 200_000), 15_000);
    if (s) joined = s;
  }
  const finalText = capBytes(joined, cfg.compress.maxBytes);
  const bytesOut = byteLen(finalText);
  if (bytesOut >= bytesIn * 0.9) return undefined; // not worth it; leave untouched

  const id = putOriginal(tool, safeOriginal);
  const note = `[frugal: compressed ${fmtKB(bytesIn)} → ${fmtKB(bytesOut)}. Full output: call frugal_fetch with id "${id}"]`;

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
