// `frugal init`: reads your Claude Code settings and prints ready-to-run commands.
// frugal itself never edits any file (S9): you run the commands, so you see every change.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { claudeConfigDir, configPath } from "./paths.js";

const TOOL_CMD = "frugal hook tool-output";
const PROMPT_CMD = "frugal hook prompt";
const COMPACT_CMD = "frugal hook pre-compact";
const START_CMD = "frugal hook session-start";
const STATUS_CMD = "frugal statusline";

export const CHAIN =
  "sh -c 'in=$(cat); a=$(printf %s \"$in\" | YOUR_EXISTING_COMMAND); b=$(printf %s \"$in\" | frugal statusline); printf \"%s  %s\\n\" \"$a\" \"$b\"'";

type Obj = Record<string, unknown>;

/** POSIX single-quote a string for a shell command line. */
export function shq(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** A status line that runs `existing` and frugal on the same stdin, side by side. */
export function chainStatus(existing: string): string {
  // `existing` lands inside sh -c '...': escape its single quotes for that layer.
  const inner = `( ${existing} )`.replace(/'/g, "'\\''");
  return CHAIN.replace("YOUR_EXISTING_COMMAND", inner);
}

function hookCommands(settings: Obj, event: string): string[] {
  const groups = (settings.hooks as Obj | undefined)?.[event];
  if (!Array.isArray(groups)) return [];
  const out: string[] = [];
  for (const g of groups) {
    const hs = (g as { hooks?: unknown } | null)?.hooks;
    if (Array.isArray(hs)) for (const h of hs) if (typeof (h as { command?: unknown } | null)?.command === "string") out.push((h as { command: string }).command);
  }
  return out;
}

export type MergeResult = { settings: Obj; changes: string[] };

/** Add frugal's hooks and status line to a settings object. Keeps everything else as it was. */
export function mergeSettings(input: Obj): MergeResult {
  const s: Obj = structuredClone(input);
  const changes: string[] = [];
  const addHook = (event: string, group: Obj, cmd: string, label: string) => {
    if (hookCommands(s, event).some((c) => c.includes("frugal") && c.includes(cmd.slice("frugal ".length)))) return;
    const hooks = (typeof s.hooks === "object" && s.hooks !== null && !Array.isArray(s.hooks) ? s.hooks : (s.hooks = {})) as Obj;
    const list = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : (hooks[event] = []) as unknown[];
    list.push(group);
    changes.push(label);
  };
  addHook("PostToolUse", { matcher: "mcp__.*|Bash", hooks: [{ type: "command", command: TOOL_CMD, timeout: 30 }] }, TOOL_CMD, "PostToolUse hook (shrinks MCP and Bash output)");
  addHook("UserPromptSubmit", { hooks: [{ type: "command", command: PROMPT_CMD, timeout: 5 }] }, PROMPT_CMD, "UserPromptSubmit hook (drift and context warnings)");
  addHook("PreCompact", { hooks: [{ type: "command", command: COMPACT_CMD, timeout: 30 }] }, COMPACT_CMD, "PreCompact hook (keeps key facts through compaction)");
  addHook("SessionStart", { matcher: "compact", hooks: [{ type: "command", command: START_CMD, timeout: 5 }] }, START_CMD, "SessionStart hook (restores saved facts after compaction, if you turn it on)");

  const sl = s.statusLine as { command?: unknown } | undefined;
  const cur = typeof sl?.command === "string" ? sl.command.trim() : "";
  if (!cur) {
    s.statusLine = { type: "command", command: STATUS_CMD, padding: 0 };
    changes.push("status line (spend and context meter)");
  } else if (!cur.includes("frugal")) {
    s.statusLine = { ...(sl as Obj), type: "command", command: chainStatus(cur) };
    changes.push("status line: your existing one and frugal's, side by side");
  }
  return { settings: s, changes };
}

/** A directory for the printed command: "$HOME/..." when under home and safe to double-quote, else single-quoted. */
function shellDir(dir: string): string {
  const home = os.homedir();
  if ((dir === home || dir.startsWith(home + path.sep)) && !/["$`\\!]/.test(dir)) return `"$HOME${dir.slice(home.length)}"`;
  return shq(dir);
}

function tilde(p: string): string {
  const home = os.homedir();
  return p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

type Target = { file: string; exists: boolean; settings?: Obj; error?: string };

function settingsTarget(): Target {
  let file = path.join(claudeConfigDir(), "settings.json");
  try {
    if (fs.lstatSync(file).isSymbolicLink()) file = fs.realpathSync(file); // edit the real file, keep the link
  } catch {
    return { file, exists: false, settings: {} };
  }
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof v !== "object" || v === null || Array.isArray(v)) return { file, exists: true, error: "is not a JSON object" };
    return { file, exists: true, settings: v as Obj };
  } catch (e) {
    return { file, exists: true, error: `could not be read as JSON (${(e as Error).message})` };
  }
}

function mcpConfigured(): boolean {
  try {
    const p = path.join(process.env.CLAUDE_CONFIG_DIR ?? os.homedir(), ".claude.json");
    const v = JSON.parse(fs.readFileSync(p, "utf8")) as { mcpServers?: Obj };
    return !!v.mcpServers?.frugal;
  } catch {
    return false;
  }
}

/** `frugal init --settings`: the merged settings.json on stdout (used by the printed command). */
export function mergedSettingsText(): { text: string; ok: boolean } {
  const t = settingsTarget();
  if (!t.settings) return { text: `frugal: ${t.file} ${t.error ?? "could not be read"}; not printing a merged copy`, ok: false };
  return { text: JSON.stringify(mergeSettings(t.settings).settings, null, 2), ok: true };
}

export function initText(): string {
  const t = settingsTarget();
  const out: string[] = ["frugal init: copy and run the commands below. frugal never edits your files itself.", ""];
  let step = 0;

  if (!t.settings) {
    out.push(`${++step}) ${t.file} ${t.error}. Fix it, then run \`frugal init\` again. Or add this by hand:`, "");
    out.push(JSON.stringify(mergeSettings({}).settings, null, 2), "");
  } else {
    const { changes } = mergeSettings(t.settings);
    if (changes.length === 0) out.push(`✓ hooks and status line already set in ${tilde(t.file)}`, "");
    else {
      const dir = shellDir(path.dirname(t.file));
      const base = path.basename(t.file); // "settings.json", or a symlink's target name
      const q = (x: string) => (/^[\w.@%+=:,-]+$/.test(x) ? x : shq(x));
      const cmd = [
        `mkdir -p ${dir}`,
        `cd ${dir}`,
        // pin the config dir so the command reads the same file even outside a wrapper session
        `${process.env.CLAUDE_CONFIG_DIR ? `CLAUDE_CONFIG_DIR=${shellDir(process.env.CLAUDE_CONFIG_DIR)} ` : ""}frugal init --settings > ${q(base + ".frugal-new")}`,
        ...(t.exists ? [`cp ${q(base)} ${q(base + ".bak-frugal")}`] : []),
        `mv ${q(base + ".frugal-new")} ${q(base)}`
      ].join(" && ");
      // in a subshell, so the `cd` does not move the user's shell
      out.push(`${++step}) Add to ${tilde(t.file)}${t.exists ? " (a backup goes to settings.json.bak-frugal)" : ""}:`);
      for (const c of changes) out.push(`     + ${c}`);
      out.push("", `   ( ${cmd} )`, "");
    }
  }

  if (mcpConfigured()) out.push("✓ frugal MCP server already added", "");
  else out.push(`${++step}) Add the frugal_fetch MCP server (lets Claude get full output back when it needs it):`, "", "   claude mcp add --scope user frugal -- frugal mcp", "");

  out.push(step ? `${step + 1}) Restart Claude Code, then check:  frugal doctor` : "All set. Check anytime with: frugal doctor", "");
  out.push(
    `Optional: set your company's prices and a monthly cap in ${tilde(configPath())}`,
    `  ${JSON.stringify({ monthlyCap: 250, prices: { default: { inputPerMTok: 0, outputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0 } } })}`,
    "Using a company wrapper that sets CLAUDE_CONFIG_DIR? Run `frugal init` inside a wrapper session so the paths above are right."
  );
  return out.join("\n");
}
