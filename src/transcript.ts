// Defensive parser for Claude Code session transcripts (JSONL).
// The format is internal to Claude Code and changes between versions, so every
// field is optional here and unknown lines are skipped. Shapes observed on 2.1.x:
//   {type:"assistant", message:{id, model, usage:{input_tokens, output_tokens,
//     cache_creation_input_tokens, cache_read_input_tokens}, content:[...]}, isSidechain}
//   {type:"user", message:{role:"user", content: string | [{type:"text"|"tool_result",...}]}}
// One API message can span several lines (one per content block) sharing message.id.
import * as fs from "node:fs";
import * as path from "node:path";
import { obj, num, str } from "./io.js";
import { claudeConfigDir } from "./paths.js";

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

export function parseLine(line: string): Record<string, unknown> | undefined {
  if (!line || line[0] !== "{") return undefined;
  try {
    return obj(JSON.parse(line));
  } catch {
    return undefined;
  }
}

export function usageOf(entry: Record<string, unknown>): { id?: string; model?: string; usage: Usage } | undefined {
  if (entry.type !== "assistant") return undefined;
  const msg = obj(entry.message);
  const u = obj(msg?.usage);
  if (!msg || !u) return undefined;
  const usage: Usage = {
    input: num(u.input_tokens) ?? 0,
    output: num(u.output_tokens) ?? 0,
    cacheRead: num(u.cache_read_input_tokens) ?? 0,
    cacheWrite: num(u.cache_creation_input_tokens) ?? 0
  };
  if (!usage.input && !usage.output && !usage.cacheRead && !usage.cacheWrite) return undefined;
  return { id: str(msg.id) ?? str(entry.requestId), model: str(msg.model), usage };
}

export function contextTokens(u: Usage): number {
  return u.input + u.cacheRead + u.cacheWrite;
}

/** Context size from the last main-thread assistant message, reading only the tail of the file. */
export function lastContextTokens(file: string, tailBytes = 1024 * 1024): number | undefined {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return undefined;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const e = parseLine(lines[i]!);
      if (!e || e.isSidechain === true) continue;
      const u = usageOf(e);
      if (u) return contextTokens(u.usage);
    }
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}

/** The user's latest real prompt (main thread), reading only the tail of the transcript. */
export function lastUserPrompt(file: string, tailBytes = 2 * 1024 * 1024): string | undefined {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return undefined;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const e = parseLine(lines[i]!);
      if (!e || e.type !== "user" || e.isSidechain === true || e.isMeta === true) continue;
      const t = textOfContent(obj(e.message)?.content);
      if (t && isRealPrompt(t)) return t.trim();
    }
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}

export type CostState = { offset: number; total: number; lastId?: string; lastCost: number; tokens: number; lastTokens: number };

export function emptyCostState(): CostState {
  return { offset: 0, total: 0, lastCost: 0, tokens: 0, lastTokens: 0 };
}

/**
 * Incrementally accumulate cost from new transcript bytes. `price` maps a model id
 * and usage to USD. Lines sharing a message id replace (not add to) the previous one.
 */
export function accumulateCost(
  file: string,
  state: CostState,
  price: (model: string | undefined, u: Usage) => number,
  maxBytes = 64 * 1024 * 1024
): CostState {
  const s = { ...state };
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return s;
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < s.offset) Object.assign(s, emptyCostState()); // file replaced/truncated
    const len = Math.min(size - s.offset, maxBytes);
    if (len <= 0) return s;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, s.offset);
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl < 0) return s; // no complete line yet
    const text = buf.subarray(0, lastNl + 1).toString("utf8");
    s.offset += lastNl + 1;
    for (const line of text.split("\n")) {
      const e = parseLine(line);
      if (!e) continue;
      const u = usageOf(e);
      if (!u) continue;
      const c = price(u.model, u.usage);
      const t = u.usage.input + u.usage.output + u.usage.cacheRead + u.usage.cacheWrite;
      if (u.id && u.id === s.lastId) {
        s.total += c - s.lastCost;
        s.tokens += t - s.lastTokens;
      } else {
        s.total += c;
        s.tokens += t;
      }
      s.lastId = u.id;
      s.lastCost = c;
      s.lastTokens = t;
    }
    return s;
  } finally {
    fs.closeSync(fd);
  }
}

// ---------- Full read for handoff ----------

export type HandoffFacts = {
  goal?: string;
  lastPrompt?: string;
  prompts: number;
  filesTouched: string[];
  openTodos: string[];
  lastError?: string;
  recentNotes: string[];
  /** Bash commands whose result was not an error (latest last, de-duplicated). */
  commandsOk: string[];
  /** URLs and issue keys mentioned by the user or the assistant (latest last). */
  links: string[];
  cwd?: string;
};

function textOfContent(c: unknown): string | undefined {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    const t = c
      .map((b) => obj(b))
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b!.text as string);
    return t.length ? t.join("\n") : undefined;
  }
  return undefined;
}

function isRealPrompt(t: string): boolean {
  const s = t.trim();
  return s.length > 0 && !s.startsWith("<") && !s.startsWith("Caveat:") && !s.startsWith("[Request interrupted");
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function extractFacts(file: string): HandoffFacts {
  const facts: HandoffFacts = { prompts: 0, filesTouched: [], openTodos: [], recentNotes: [], commandsOk: [], links: [] };
  const pendingBash = new Map<string, string>();
  const cmds: string[] = [];
  const links: string[] = [];
  const noteLinks = (t: string) => {
    for (const m of t.matchAll(/https?:\/\/[^\s)>\]"'`]+|\b[A-Z][A-Z0-9]+-\d+\b/g)) links.push(m[0].replace(/[.,;:]+$/, ""));
  };
  const text = fs.readFileSync(file, "utf8");
  const files = new Set<string>();
  const notes: string[] = [];
  for (const line of text.split("\n")) {
    const e = parseLine(line);
    if (!e || e.isSidechain === true) continue;
    if (!facts.cwd && typeof e.cwd === "string") facts.cwd = e.cwd;
    const msg = obj(e.message);
    if (!msg) continue;
    if (e.type === "user") {
      const t = textOfContent(msg.content);
      if (t && isRealPrompt(t) && e.isMeta !== true) {
        facts.prompts++;
        if (!facts.goal) facts.goal = t.trim();
        facts.lastPrompt = t.trim();
        noteLinks(t);
      }
      if (Array.isArray(msg.content)) {
        for (const b of msg.content) {
          const o = obj(b);
          if (o?.type !== "tool_result") continue;
          const id = str(o.tool_use_id);
          if (o.is_error === true) {
            const et = textOfContent(o.content) ?? "";
            if (et.trim()) facts.lastError = et.trim();
          } else if (id && pendingBash.has(id)) cmds.push(pendingBash.get(id)!);
          if (id) pendingBash.delete(id);
        }
      }
    } else if (e.type === "assistant" && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        const o = obj(b);
        if (!o) continue;
        if (o.type === "text" && typeof o.text === "string" && o.text.trim()) {
          notes.push(o.text.trim());
          noteLinks(o.text);
        }
        if (o.type === "tool_use") {
          const name = str(o.name) ?? "";
          const input = obj(o.input) ?? {};
          const id = str(o.id);
          const c = str(input.command);
          if (name === "Bash" && id && c) pendingBash.set(id, c.replace(/\s+/g, " ").trim().slice(0, 160));
          if (EDIT_TOOLS.has(name)) {
            const p = str(input.file_path) ?? str(input.notebook_path);
            if (p) files.add(p);
          }
          if (name === "TodoWrite" && Array.isArray(input.todos)) {
            facts.openTodos = input.todos
              .map((t) => obj(t))
              .filter((t) => t && t.status !== "completed" && typeof t.content === "string")
              .map((t) => `${t!.content as string}${t!.status === "in_progress" ? " (in progress)" : ""}`);
          }
        }
      }
    }
  }
  const cwd = facts.cwd;
  facts.filesTouched = [...files].map((f) => (cwd && f.startsWith(cwd + path.sep) ? path.relative(cwd, f) : f));
  facts.recentNotes = notes.slice(-3);
  const lastUnique = (xs: string[], n: number) => [...new Set(xs.reverse())].slice(0, n).reverse();
  facts.commandsOk = lastUnique(cmds, 8);
  facts.links = lastUnique(links, 15);
  return facts;
}

export type ContextPart = { tool: string; results: number; bytes: number };

/**
 * What fills the context since the last compaction: tool results by tool, plus the total bytes of
 * all message content. Bytes, not tokens: used for shares ("3 results = 41% of context").
 */
export function contextBreakdown(file: string, maxBytes = 32 * 1024 * 1024): { total: number; parts: ContextPart[] } | undefined {
  let text: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - maxBytes);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
  const lines = text.split("\n");
  let from = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.includes("compact_boundary")) {
      from = i + 1;
      break;
    }
  }
  const names = new Map<string, string>();
  const per = new Map<string, ContextPart>();
  let total = 0;
  for (const line of lines.slice(from)) {
    const e = parseLine(line);
    if (!e || e.isSidechain === true) continue;
    const content = obj(e.message)?.content;
    if (!Array.isArray(content)) {
      if (typeof content === "string") total += content.length;
      continue;
    }
    for (const b of content) {
      const o = obj(b);
      if (!o) continue;
      const size = JSON.stringify(o.type === "tool_result" ? o.content ?? "" : o.type === "tool_use" ? o.input ?? "" : o.text ?? "").length;
      total += size;
      if (o.type === "tool_use") {
        const id = str(o.id);
        if (id) names.set(id, str(o.name) ?? "?");
      } else if (o.type === "tool_result") {
        const tool = names.get(str(o.tool_use_id) ?? "") ?? "?";
        const p = per.get(tool) ?? { tool, results: 0, bytes: 0 };
        p.results++;
        p.bytes += size;
        per.set(tool, p);
      }
    }
  }
  return { total, parts: [...per.values()].sort((a, b) => b.bytes - a.bytes) };
}

/** Claude Code's projects dir naming: non-alphanumerics become "-". */
export function projectDirFor(cwd: string): string {
  return path.join(claudeConfigDir(), "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
}

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function findTranscript(opts: { session?: string; cwd: string }): string | undefined {
  const root = path.join(claudeConfigDir(), "projects");
  if (opts.session) {
    if (!SESSION_RE.test(opts.session)) return undefined;
    const direct = path.join(projectDirFor(opts.cwd), `${opts.session}.jsonl`);
    if (fs.existsSync(direct)) return direct;
    let dirs: string[];
    try {
      dirs = fs.readdirSync(root);
    } catch {
      return undefined;
    }
    for (const d of dirs) {
      const p = path.join(root, d, `${opts.session}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
    return undefined;
  }
  const dir = projectDirFor(opts.cwd);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return undefined;
  }
  let best: { p: string; m: number } | undefined;
  for (const n of names) {
    const p = path.join(dir, n);
    const m = fs.statSync(p).mtimeMs;
    if (!best || m > best.m) best = { p, m };
  }
  return best?.p;
}
