// UserPromptSubmit hook: topic drift + context bloat. Never blocks; only adds a note.
import * as path from "node:path";
import type { Config } from "../config.js";
import { dataPath, readPrivateJson, writePrivateFile } from "../paths.js";
import { redact } from "../redact.js";
import { cosine, embed } from "../ollama.js";
import { contextBreakdown, lastContextTokens } from "../transcript.js";
import { faultPoint, str } from "../io.js";
import { ktok } from "../statusline.js";
import { isPaused } from "../pause.js";

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
const RECENT = 3;
const DRIFT_COOLDOWN_MS = 30 * 60_000;

type Recent = { kw: string[]; emb?: number[] };
export type SessionState = {
  v: 1;
  goal: string;
  goalKw: string[];
  goalEmb?: number[];
  recent: Recent[];
  created: number;
  lastDriftWarn?: number;
  lastBloatWarnTokens?: number;
};

const STOP = new Set(
  (
    "the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who boy did its let put say she too use " +
    "this that with have from they will would there their what about which when make like time just know take into year your good some could them than then look only come over think also back after work first well even want because these give most " +
    "please help need should does doing done here where while being been were more very much many each other such using used file files code fix add make sure let's lets okay ok yes thanks thank can't don't it's i'm"
  ).split(" ")
);

export function keywords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, " ")
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
  return [...new Set(words)];
}

export function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const A = new Set(a);
  const B = new Set(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function sessionFile(id: string): string {
  return path.join(dataPath("sessions"), `${id}.json`);
}

export const DRIFT_NOTE =
  'frugal: this looks like a new topic. Run "frugal handoff" and start a fresh session to save context.';

/** "3 mcp__slack__search results ≈ 41% of context" for the biggest tool(s), when they matter. */
export function bloatReason(b: { total: number; parts: { tool: string; results: number; bytes: number }[] } | undefined): string {
  if (!b || b.total <= 0) return "";
  const top = b.parts.filter((p) => p.bytes / b.total >= 0.1).slice(0, 2);
  if (!top.length) return "";
  return ` Largest: ${top.map((p) => `${p.results} ${p.tool} result${p.results === 1 ? "" : "s"} ≈ ${Math.round((p.bytes / b.total) * 100)}%`).join(", ")}.`;
}

export function bloatNote(tokens: number, reason = ""): string {
  return `frugal: context is ${ktok(tokens)} tokens.${reason} Consider "frugal handoff" and a fresh session (or /compact).`;
}

export async function handlePrompt(input: Record<string, unknown>, cfg: Config, now = Date.now()): Promise<string | undefined> {
  faultPoint("prompt");
  const session = str(input.session_id);
  const prompt = str(input.prompt);
  if (!session || !SESSION_RE.test(session) || !prompt || isPaused(now)) return undefined;
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("!")) return undefined;

  const file = sessionFile(session);
  const st = readPrivateJson<SessionState>(file);
  const kw = keywords(trimmed);
  const notes: string[] = [];
  const ctxNotes: string[] = [];
  const embBudget = 900;

  if (!st || st.v !== 1) {
    const goal = redact(trimmed).slice(0, 2000);
    const fresh: SessionState = { v: 1, goal, goalKw: kw, recent: [], created: now };
    if (cfg.ollama.enabled) {
      const e = await embed(cfg, [goal], embBudget);
      if (e?.[0]) fresh.goalEmb = e[0];
    }
    writePrivateFile(file, JSON.stringify(fresh));
    return undefined;
  }

  // ---- drift ----
  let drift: boolean;
  let emb: number[] | undefined;
  const longEnough = kw.length >= 4;
  if (longEnough) {
    if (cfg.ollama.enabled && st.goalEmb) {
      const e = await embed(cfg, [trimmed], embBudget);
      emb = e?.[0];
    }
    if (emb && st.goalEmb) {
      const sims = [cosine(emb, st.goalEmb), ...st.recent.filter((r) => r.emb).map((r) => cosine(emb!, r.emb!))];
      drift = Math.max(...sims) < cfg.driftThreshold;
    } else {
      const sims = [jaccard(kw, st.goalKw), ...st.recent.map((r) => jaccard(kw, r.kw))];
      drift = Math.max(...sims) < cfg.jaccardThreshold;
    }
    if (drift && (!st.lastDriftWarn || now - st.lastDriftWarn > DRIFT_COOLDOWN_MS)) {
      notes.push(DRIFT_NOTE);
      ctxNotes.push(
        "frugal (local cost tool) note: the user's new prompt looks unrelated to this session's original goal. Handle the request normally. In one short sentence at the end, you may suggest running `frugal handoff` and starting a fresh session to save context."
      );
      st.lastDriftWarn = now;
    }
    if (!drift) {
      st.recent = [...st.recent, { kw, ...(emb ? { emb } : {}) }].slice(-RECENT);
    }
  }

  // ---- bloat ----
  const tp = str(input.transcript_path);
  const tokens = tp ? lastContextTokens(tp) : undefined;
  if (tokens !== undefined && tokens > cfg.contextWarnTokens) {
    const last = st.lastBloatWarnTokens ?? 0;
    if (tokens > last * 1.2) {
      const note = bloatNote(tokens, bloatReason(contextBreakdown(tp!)));
      notes.push(note);
      ctxNotes.push(`frugal (local cost tool) note: ${note.slice(8)}`);
      st.lastBloatWarnTokens = tokens;
    }
  }

  writePrivateFile(file, JSON.stringify(st));
  if (!notes.length) return undefined;
  return JSON.stringify({
    systemMessage: notes.join("\n"),
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: ctxNotes.join("\n")
    }
  });
}
