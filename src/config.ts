// Config load + strict validation + loopback guard. Unknown keys are an error.
import { configPath } from "./paths.js";
import { isLoopbackUrl, isRemoteOllamaModel } from "./net.js";
import * as fs from "node:fs";

export type Price = {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok: number;
  cacheWritePerMTok: number;
};

/** Per-tool rule, matched by exact name or a trailing-* prefix. Everything here is opt-in. */
export type ToolRule = {
  keepFields?: string[];
  skip?: boolean;
  /** Cap prose per string / per record inside a string; fact lines are always kept. */
  itemMaxChars?: number;
  /** Keep at most this many items per list (the rest are counted in a "…N more" marker). */
  maxItems?: number;
  /** Local-model routing: rank items by relevance to the request, summarize long prose items, or both. */
  route?: "rank" | "summarize" | "both";
};

export type Config = {
  monthlyCap: number;
  currency: string;
  /** "auto": statusline cost field, else transcript × prices. "transcript": always use your price table. */
  costSource: "auto" | "statusline" | "transcript";
  prices: Record<string, Price>;
  contextWarnTokens: number;
  driftThreshold: number;
  jaccardThreshold: number;
  ollama: { url: string; chatModel: string; embedModel: string; enabled: boolean };
  compress: {
    minBytes: number;
    maxBytes: number;
    maxArrayItems: number;
    summarize: boolean;
    denyKeys: string[];
    tools: Record<string, ToolRule>;
    /** Leave output untouched unless frugal saves at least this % ... */
    minSavingPct: number;
    /** ... or at least this many bytes (large results: a small % is still many tokens). */
    minSavingBytes: number;
    /** Identical MCP result already in context this session: replace with a pointer. */
    dedupe: boolean;
  };
  /** Local-model routing (opt-in per tool via compress.tools[...].route). */
  routing: { topK: number; budgetMs: number; summarizeMinChars: number; maxSummaries: number };
  /** PreCompact / SessionStart(compact) hooks. */
  compaction: { instructions: boolean; reinject: boolean };
  cache: { ttlHours: number; maxMB: number };
  /** Bash output: repeat-skip + light terminal cleanup. File contents are never rewritten. */
  bash: { enabled: boolean; dedupe: boolean; cleanup: boolean; minBytes: number; maxAgeMinutes: number };
};

export const DEFAULTS: Config = {
  monthlyCap: 0,
  currency: "USD",
  costSource: "auto",
  prices: { default: { inputPerMTok: 0, outputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0 } },
  contextWarnTokens: 120000,
  driftThreshold: 0.35,
  jaccardThreshold: 0.08,
  ollama: { url: "http://127.0.0.1:11434", chatModel: "qwen3:4b", embedModel: "nomic-embed-text", enabled: true },
  // Lossless-by-default: no caps. Set maxBytes / maxArrayItems > 0 to opt in to shortening.
  compress: { minBytes: 2048, maxBytes: 0, maxArrayItems: 0, summarize: false, denyKeys: [], tools: {}, minSavingPct: 10, minSavingBytes: 4096, dedupe: true },
  routing: { topK: 5, budgetMs: 12000, summarizeMinChars: 1500, maxSummaries: 6 },
  compaction: { instructions: true, reinject: false },
  cache: { ttlHours: 24, maxMB: 200 },
  bash: { enabled: true, dedupe: true, cleanup: true, minBytes: 1024, maxAgeMinutes: 60 }
};

export class ConfigError extends Error {}

type Shape = "number" | "string" | "boolean" | "string[]" | { [k: string]: Shape } | ["record", Shape] | ["enum", string[]];

const PRICE: Shape = { inputPerMTok: "number", outputPerMTok: "number", cacheReadPerMTok: "number", cacheWritePerMTok: "number" };

const SCHEMA: Shape = {
  monthlyCap: "number",
  currency: "string",
  costSource: ["enum", ["auto", "statusline", "transcript"]],
  prices: ["record", PRICE],
  contextWarnTokens: "number",
  driftThreshold: "number",
  jaccardThreshold: "number",
  ollama: { url: "string", chatModel: "string", embedModel: "string", enabled: "boolean" },
  compress: {
    minBytes: "number",
    maxBytes: "number",
    maxArrayItems: "number",
    summarize: "boolean",
    denyKeys: "string[]",
    tools: ["record", { keepFields: "string[]", skip: "boolean", itemMaxChars: "number", maxItems: "number", route: ["enum", ["rank", "summarize", "both"]] }],
    minSavingPct: "number",
    minSavingBytes: "number",
    dedupe: "boolean"
  },
  routing: { topK: "number", budgetMs: "number", summarizeMinChars: "number", maxSummaries: "number" },
  compaction: { instructions: "boolean", reinject: "boolean" },
  cache: { ttlHours: "number", maxMB: "number" },
  bash: { enabled: "boolean", dedupe: "boolean", cleanup: "boolean", minBytes: "number", maxAgeMinutes: "number" }
};

function check(v: unknown, shape: Shape, at: string): void {
  if (shape === "number") {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new ConfigError(`${at}: expected non-negative number`);
  } else if (shape === "string") {
    if (typeof v !== "string") throw new ConfigError(`${at}: expected string`);
  } else if (shape === "boolean") {
    if (typeof v !== "boolean") throw new ConfigError(`${at}: expected boolean`);
  } else if (shape === "string[]") {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new ConfigError(`${at}: expected string array`);
  } else if (Array.isArray(shape)) {
    if (shape[0] === "enum") {
      if (typeof v !== "string" || !(shape[1] as string[]).includes(v))
        throw new ConfigError(`${at}: expected one of ${(shape[1] as string[]).join(", ")}`);
      return;
    }
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ConfigError(`${at}: expected object`);
    for (const [k, x] of Object.entries(v)) check(x, shape[1] as Shape, `${at}.${k}`);
  } else {
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ConfigError(`${at}: expected object`);
    for (const k of Object.keys(v)) if (!(k in shape)) throw new ConfigError(`${at}.${k}: unknown key`);
    for (const [k, x] of Object.entries(v)) check(x, shape[k] as Shape, `${at}.${k}`);
  }
}

function merge<T>(base: T, over: unknown): T {
  if (typeof over !== "object" || over === null || Array.isArray(over)) return (over ?? base) as T;
  if (typeof base !== "object" || base === null || Array.isArray(base)) return over as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? merge(out[k], v) : v;
  return out as T;
}

export function validateConfig(raw: unknown): Config {
  check(raw, SCHEMA, "config");
  // Price entries may be partial in the file; missing fields default to 0.
  const r = raw as Partial<Config>;
  const cfg = merge(DEFAULTS, raw) as Config;
  if (r.prices) {
    cfg.prices = { default: DEFAULTS.prices.default!, ...Object.fromEntries(
      Object.entries(r.prices).map(([k, p]) => [k, { ...DEFAULTS.prices.default!, ...p }])
    ) };
  }
  if (!isLoopbackUrl(cfg.ollama.url)) throw new ConfigError(`config.ollama.url must be a loopback address (got ${cfg.ollama.url})`);
  for (const k of ["chatModel", "embedModel"] as const) {
    if (isRemoteOllamaModel(cfg.ollama[k]))
      throw new ConfigError(`config.ollama.${k}: "${cfg.ollama[k]}" is an Ollama cloud model, which sends data to ollama.com. Use a local model.`);
  }
  if (cfg.compress.minSavingPct > 100) throw new ConfigError("config.compress.minSavingPct must be between 0 and 100");
  for (const [k, r] of Object.entries(cfg.compress.tools)) {
    if (r.itemMaxChars !== undefined && r.itemMaxChars !== 0 && r.itemMaxChars < 80)
      throw new ConfigError(`config.compress.tools.${k}.itemMaxChars must be 0 (off) or at least 80`);
  }
  if (cfg.routing.budgetMs > 25000) throw new ConfigError("config.routing.budgetMs must be at most 25000 (the hook's own time limit)");
  if (cfg.driftThreshold > 1 || cfg.jaccardThreshold > 1) throw new ConfigError("config: thresholds must be between 0 and 1");
  if (cfg.compress.maxBytes !== 0 && cfg.compress.maxBytes < 512)
    throw new ConfigError("config.compress.maxBytes must be 0 (no cap) or at least 512");
  return cfg;
}

export function loadConfig(file = configPath()): Config {
  let text: string | undefined;
  try {
    text = readPrivateFileOrPlain(file);
  } catch (e) {
    throw new ConfigError(`cannot read ${file}: ${(e as Error).message}`);
  }
  if (text === undefined) return structuredClone(DEFAULTS);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${file}: invalid JSON: ${(e as Error).message}`);
  }
  return validateConfig(raw);
}

// The config lives outside the data dir, so use a plain (symlink-refusing) read.
function readPrivateFileOrPlain(file: string): string | undefined {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) throw new Error("refusing symlinked config");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  return fs.readFileSync(file, "utf8");
}

/** Normalise provider-specific model ids (Vertex, Bedrock) to the plain Anthropic id. */
export function normalizeModel(id: string | undefined): string {
  if (!id) return "default";
  let m = id.trim().toLowerCase();
  m = m.replace(/\[[^\]]*\]$/, ""); // claude-opus-5-5[1m]
  m = m.replace(/^(?:[a-z]{2}\.)?anthropic\./, ""); // bedrock: us.anthropic.claude-...
  m = m.replace(/^.*\/models\//, ""); // vertex resource path
  m = m.replace(/@.*$/, ""); // vertex: claude-sonnet-4-5@20250929
  m = m.replace(/-v\d+(?::\d+)?$/, ""); // bedrock: -v1:0
  m = m.replace(/-\d{8}$/, ""); // dated snapshot suffix
  return m;
}

export function priceFor(cfg: Config, model: string | undefined): Price {
  const n = normalizeModel(model);
  if (cfg.prices[n]) return cfg.prices[n];
  // Longest configured prefix wins (e.g. "claude-opus" matches "claude-opus-5-5").
  const keys = Object.keys(cfg.prices).filter((k) => k !== "default" && n.startsWith(k)).sort((a, b) => b.length - a.length);
  return cfg.prices[keys[0] ?? "default"] ?? DEFAULTS.prices.default!;
}

export function pricesUnset(cfg: Config): boolean {
  return Object.values(cfg.prices).every((p) => p.inputPerMTok === 0 && p.outputPerMTok === 0);
}
