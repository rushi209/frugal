// Deterministic pruning pipeline for MCP tool output (spec §4.1 steps 1-7).

export type CompressOptions = {
  maxBytes: number;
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

function prune(v: unknown, o: CompressOptions, deny: Set<string>, keep: Set<string> | undefined): unknown {
  if (Array.isArray(v)) {
    const items = v.map((x) => prune(x, o, deny, keep)).filter((x) => !isEmpty(x));
    if (items.length > o.maxArrayItems) {
      const extra = items.length - o.maxArrayItems;
      return [...items.slice(0, o.maxArrayItems), `…${extra} more`];
    }
    return items;
  }
  if (typeof v === "object" && v !== null) {
    const src = v as Record<string, unknown>;
    const hasHtmlUrl = "html_url" in src;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(src)) {
      if (deny.has(k)) continue;
      if (hasHtmlUrl && k !== "html_url" && k.endsWith("_url")) continue;
      const isContainer = typeof x === "object" && x !== null;
      if (keep && !keep.has(k) && !isContainer) continue;
      const p = prune(x, o, deny, keep);
      if (keep && !keep.has(k) && isContainer && isEmpty(p)) continue;
      if (isEmpty(p)) continue;
      out[k] = p;
    }
    return out;
  }
  if (typeof v === "string") return cleanText(v);
  return v;
}

export function cleanText(s: string): string {
  return s
    .replace(ANSI, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+\n/g, "\n")
    .replace(/[ \t\f\v]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function capBytes(s: string, max: number): string {
  if (byteLen(s) <= max) return s;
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
      return JSON.stringify(prune(parsed, o, deny, keep) ?? null);
    } catch {
      // not JSON, fall through
    }
  }
  return cleanText(text);
}

/** Full deterministic pipeline: steps 1-7. */
export function compressText(text: string, o: CompressOptions): string {
  return capBytes(pruneText(text, o), o.maxBytes);
}

export function fmtKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)}KB`;
}
