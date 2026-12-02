// Deterministic pruning pipeline for MCP tool output (spec §4.1 steps 1-7).
import { htmlToText, looksLikeHtml } from "./html.js";

export type CompressOptions = {
  /** 0 = no size cap (default): output is only pruned of noise, never shortened. */
  maxBytes: number;
  /** 0 = never truncate arrays (default). */
  maxArrayItems: number;
  denyKeys: string[];
  keepFields?: string[];
};

export const DEFAULT_DENY = ["avatarUrls", "self", "_links", "iconUrl", "expand", "node_id"];

// eslint-disable-next-line no-control-regex -- matching ANSI escapes is the point
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function byteLen(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

/** Counter blocks where nothing happened, e.g. {"+1":0,"-1":0,"heart":0,...}: at least 3 keys, all 0/false. */
function isAllZero(v: unknown): boolean {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const vals = Object.values(v);
  return vals.length >= 3 && vals.every((x) => x === 0 || x === false);
}

function prune(v: unknown, o: CompressOptions, deny: Set<string>, keep: Set<string> | undefined): unknown {
  if (Array.isArray(v)) {
    const items = v.map((x) => prune(x, o, deny, keep)).filter((x) => !isEmpty(x));
    if (o.maxArrayItems > 0 && items.length > o.maxArrayItems) {
      const extra = items.length - o.maxArrayItems;
      return [...items.slice(0, o.maxArrayItems), `…${extra} more`];
    }
    return items;
  }
  if (typeof v === "object" && v !== null) {
    const src = v as Record<string, unknown>;
    const hasHtmlUrl = "html_url" in src;
    // A human-readable identifier makes a numeric surrogate id redundant (GitHub number/login, Jira key).
    const hasHumanId = ["number", "key", "login", "slug"].some((k) => typeof src[k] === "string" || typeof src[k] === "number");
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(src)) {
      if (deny.has(k)) continue;
      if (hasHtmlUrl && k !== "html_url" && (k.endsWith("_url") || k === "url")) continue;
      if (hasHumanId && k === "id" && (typeof x === "number" || (typeof x === "string" && /^\d+$/.test(x)))) continue;
      const isContainer = typeof x === "object" && x !== null;
      if (keep && !keep.has(k) && !isContainer) continue;
      const p = prune(x, o, deny, keep);
      if (keep && !keep.has(k) && isContainer && isEmpty(p)) continue;
      if (isEmpty(p) || isAllZero(p)) continue;
      out[k] = p;
    }
    return out;
  }
  if (typeof v === "string") return cleanText(looksLikeHtml(v) ? htmlToText(v) : v);
  return v;
}

/**
 * Conservative, content-preserving cleanup: ANSI codes, CRLF, trailing whitespace, runs of 3+
 * blank lines. Never touches spacing inside a line, so code indentation and alignment survive.
 */
export function cleanText(s: string): string {
  return s
    .replace(ANSI, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+\n/g, "\n")
    .replace(/[ \t\f\v]+$/, "")
    .replace(/\n{4,}/g, "\n\n\n");
}

export function capBytes(s: string, max: number): string {
  if (max <= 0 || byteLen(s) <= max) return s;
  const marker = "\n…[frugal: truncated]";
  const budget = Math.max(0, max - byteLen(marker));
  // Cut on a UTF-8 boundary.
  const buf = Buffer.from(s, "utf8").subarray(0, budget);
  let cut = buf.toString("utf8");
  if (cut.endsWith("�")) cut = cut.slice(0, -1);
  return cut + marker;
}

/** Steps 1-6. Returns the pruned text (before the byte cap). */
export function pruneText(text: string, o: CompressOptions): string {
  const deny = new Set([...DEFAULT_DENY, ...o.denyKeys]);
  const keep = o.keepFields && o.keepFields.length ? new Set(o.keepFields) : undefined;
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return fitJson(prune(parsed, o, deny, keep) ?? null, o);
    } catch {
      // not JSON, fall through
    }
  }
  return cleanText(looksLikeHtml(text) ? htmlToText(text) : text);
}

function shrink(v: unknown, maxStr: number, maxItems: number): unknown {
  if (typeof v === "string") {
    return v.length > maxStr ? `${v.slice(0, maxStr)}…[+${v.length - maxStr} chars]` : v;
  }
  if (Array.isArray(v)) {
    const isMarker = (x: unknown) => typeof x === "string" && /^…\d+ more$/.test(x);
    const real = v.filter((x) => !isMarker(x));
    const prevExtra = v.filter(isMarker).reduce<number>((a, x) => a + Number(/\d+/.exec(x as string)![0]), 0);
    const kept = real.slice(0, maxItems).map((x) => shrink(x, maxStr, maxItems));
    const extra = real.length - kept.length + prevExtra;
    return extra > 0 ? [...kept, `…${extra} more`] : kept;
  }
  if (typeof v === "object" && v !== null) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shrink(x, maxStr, maxItems)]));
  }
  return v;
}

/**
 * Step 7 for JSON: fit under maxBytes structurally instead of cutting bytes, so every
 * record keeps its ids/titles. Shorten long strings first, then thin arrays.
 */
export function fitJson(v: unknown, o: CompressOptions): string {
  let s = JSON.stringify(v);
  if (o.maxBytes <= 0 || byteLen(s) <= o.maxBytes) return s;
  const cap = o.maxArrayItems > 0 ? o.maxArrayItems : 1000;
  // 1) shorten long strings, keeping every record
  for (const maxStr of [2000, 600, 240, 120, 80]) {
    s = JSON.stringify(shrink(v, maxStr, cap));
    if (byteLen(s) <= o.maxBytes) return s;
  }
  // 2) then keep as many records as fit (largest n first)
  for (let n = Math.min(cap, 100) - 1; n >= 1; n--) {
    s = JSON.stringify(shrink(v, 80, n));
    if (byteLen(s) <= o.maxBytes) return s;
  }
  return s; // compressText's byte cap is the last resort
}

/** Full deterministic pipeline: steps 1-7. */
export function compressText(text: string, o: CompressOptions): string {
  return capBytes(pruneText(text, o), o.maxBytes);
}

export function fmtKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)}KB`;
}
