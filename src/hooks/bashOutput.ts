// PostToolUse for Claude Code's Bash tool. Two lossless steps, never on file contents' text:
//  1. Repeat-skip: if this exact output was already shown earlier in the session (and is still in
//     context), replace it with a short pointer to that earlier result.
//  2. Light cleanup (not for file-reading commands): apply carriage-return overwrites the way a
//     terminal would, strip ANSI codes and trailing spaces, fold runs of identical lines.
// Observed tool_response shape (Claude Code 2.1.x): {stdout, stderr, interrupted, isImage, noOutputExpected}.
import * as path from "node:path";
import type { Config } from "../config.js";
import { byteLen, fmtKB } from "../compress.js";
import { checkRepeat, contentKey } from "../seen.js";
import { redact } from "../redact.js";
import { recordSafe } from "../metrics.js";
import { faultPoint, obj, str } from "../io.js";
import { isPaused } from "../pause.js";


// Commands whose output is file content Claude may copy into an edit: never rewrite their text.
const FILE_READERS = new Set(["cat", "bat", "sed", "awk", "head", "tail", "nl", "less", "more", "xxd", "od", "strings", "tac", "cut"]);

/** First real program in a command line, skipping `cd x &&`, env assignments, sudo/time/env. */
export function mainProgram(cmd: string): string {
  let rest = cmd.trim();
  // drop leading `cd ... &&` / `cd ...;` segments
  for (;;) {
    const m = /^cd\s+(?:"[^"]*"|'[^']*'|[^;&|]+?)\s*(?:&&|;)\s*/.exec(rest);
    if (!m) break;
    rest = rest.slice(m[0].length);
  }
  const words = rest.split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!) || ["sudo", "time", "env", "nice", "command"].includes(words[i]!))) i++;
  return path.basename(words[i] ?? "");
}

export function isFileRead(cmd: string): boolean {
  const prog = mainProgram(cmd);
  if (FILE_READERS.has(prog)) return true;
  // git show <rev>:<path> prints a file verbatim
  return prog === "git" && /\bgit\s+show\s+\S*:\S+/.test(cmd);
}

/** What a terminal would display: each \r returns to line start, later text overwrites earlier. */
function applyCarriageReturns(line: string): string {
  if (!line.includes("\r")) return line;
  const parts = line.split("\r");
  let shown = "";
  for (const p of parts) shown = p + shown.slice(p.length);
  return shown;
}

// eslint-disable-next-line no-control-regex -- matching ANSI escapes is the point
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Za-z0-9]/g;

export function cleanTerminalText(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((l) => applyCarriageReturns(l).replace(ANSI, "").replace(/[ \t]+$/, ""));
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i]) j++;
    const run = j - i;
    out.push(lines[i]!);
    if (run >= 3 && lines[i] !== "") out.push(`[frugal: previous line repeated ${run - 1} more times]`);
    else for (let k = 1; k < run; k++) out.push(lines[i]!);
    i = j;
  }
  return out.join("\n");
}

export async function handleBashOutput(input: Record<string, unknown>, cfg: Config, now = Date.now()): Promise<string | undefined> {
  if (!cfg.bash.enabled || isPaused(now)) return undefined;
  const resp = obj(input.tool_response);
  const stdout = str(resp?.stdout);
  if (!resp || stdout === undefined) return undefined;
  const stderr = str(resp.stderr) ?? "";
  if (resp.isImage === true) return undefined;
  const bytesIn = byteLen(stdout) + byteLen(stderr);
  if (bytesIn < cfg.bash.minBytes) return undefined;
  faultPoint("bash");

  const cmd = str(obj(input.tool_input)?.command) ?? "";
  const session = str(input.session_id);
  const transcript = str(input.transcript_path);
  const started = Date.now();

  // ---- 1. repeat-skip ----
  if (cfg.bash.dedupe) {
    const label = redact(cmd).replace(/\s+/g, " ").slice(0, 120);
    const prev = checkRepeat("bash", session, transcript, contentKey(stdout, stderr), label, cfg.bash.maxAgeMinutes * 60_000, now);
    if (prev) {
      const stub = `[frugal: identical to the output of an earlier command in this session (\`${prev.label}\`, ${fmtKB(bytesIn)}). That result is still above; refer to it.]`;
      recordSafe({ ts: Date.now(), kind: "compress", outcome: "repeat", tool: "Bash", bytesIn, bytesOut: byteLen(stub), durationMs: Date.now() - started });
      return JSON.stringify({
        hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: { ...resp, stdout: stub, stderr: "" } }
      });
    }
  }

  // ---- 2. light cleanup (never for file contents) ----
  if (!cfg.bash.cleanup || isFileRead(cmd)) return undefined;
  const out = cleanTerminalText(stdout);
  const err = cleanTerminalText(stderr);
  const bytesOut = byteLen(out) + byteLen(err);
  if (bytesOut > bytesIn * 0.9) return undefined; // not worth changing
  recordSafe({ ts: Date.now(), kind: "compress", outcome: "lossless", tool: "Bash", bytesIn, bytesOut, durationMs: Date.now() - started });
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: { ...resp, stdout: out, stderr: err } }
  });
}
