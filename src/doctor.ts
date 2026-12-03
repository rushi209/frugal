// `frugal doctor`: read-only checks. Never modifies anything.
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { ConfigError, loadConfig, pricesUnset, type Config } from "./config.js";
import { checkPerms, claudeConfigDir, configPath, dataDir } from "./paths.js";
import { ollamaAvailable } from "./ollama.js";

type Line = { level: "ok" | "warn" | "fail" | "info"; msg: string };

function readJson(p: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(p, "utf8"));
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function managedSettingsPaths(): string[] {
  if (process.platform === "darwin") return ["/Library/Application Support/ClaudeCode/managed-settings.json"];
  if (process.platform === "win32") return ["C:\\Program Files\\ClaudeCode\\managed-settings.json"];
  return ["/etc/claude-code/managed-settings.json"];
}

function hookCommands(settings: Record<string, unknown> | undefined, event: string): string[] {
  const hooks = settings?.hooks as Record<string, unknown> | undefined;
  const groups = hooks?.[event];
  if (!Array.isArray(groups)) return [];
  const cmds: string[] = [];
  for (const g of groups) {
    const hs = (g as { hooks?: unknown }).hooks;
    if (Array.isArray(hs)) for (const h of hs) if (typeof (h as { command?: unknown }).command === "string") cmds.push((h as { command: string }).command);
  }
  return cmds;
}

export async function doctor(cwd = process.cwd()): Promise<{ text: string; ok: boolean }> {
  const L: Line[] = [];
  const major = Number(process.versions.node.split(".")[0]);
  L.push(major >= 22 ? { level: "ok", msg: `Node ${process.versions.node}` } : { level: "fail", msg: `Node ${process.versions.node}: need 22+ (Node 20 is end-of-life)` });

  let cfg: Config | undefined;
  try {
    cfg = loadConfig();
    L.push({ level: "ok", msg: fs.existsSync(configPath()) ? `config valid: ${configPath()}` : `no config file, using defaults (${configPath()})` });
  } catch (e) {
    L.push({ level: "fail", msg: e instanceof ConfigError ? e.message : `config: ${(e as Error).message}` });
  }

  if (cfg) {
    if (pricesUnset(cfg))
      L.push({ level: "warn", msg: "prices are unset (all 0). Status line uses Claude Code's cost estimate if present; set your company's prices in config.prices." });
    if (cfg.monthlyCap === 0) L.push({ level: "warn", msg: "monthlyCap is unset: status line shows spend without a cap" });
    L.push({ level: "ok", msg: `network: only ${cfg.ollama.url} (loopback) is ever contacted` });
    if (cfg.ollama.enabled) {
      const o = await ollamaAvailable(cfg, 1500);
      if (!o.ok) L.push({ level: "info", msg: `Ollama not reachable at ${cfg.ollama.url}: deterministic fallbacks in use` });
      else {
        L.push({ level: "ok", msg: `Ollama reachable at ${cfg.ollama.url}` });
        for (const m of [cfg.ollama.chatModel, cfg.ollama.embedModel]) {
          const has = o.models.some((x) => x === m || x === `${m}:latest` || x.split(":")[0] === m);
          if (!has) L.push({ level: "warn", msg: `Ollama model "${m}" not pulled (run: ollama pull ${m})` });
          const sameModel = (x: string) => x === m || x === `${m}:latest`;
          if (o.remote.some(sameModel))
            L.push({ level: "fail", msg: `Ollama model "${m}" is served remotely (Ollama cloud): data would leave this machine. Use a local model.` });
        }
      }
    } else L.push({ level: "info", msg: "Ollama disabled in config: deterministic fallbacks in use" });
  }

  try {
    const st = fs.lstatSync(dataDir());
    if (st.isSymbolicLink()) L.push({ level: "fail", msg: `data dir is a symlink: ${dataDir()}` });
    else {
      const issues = checkPerms();
      if (issues.length) for (const i of issues) L.push({ level: "fail", msg: i });
      else L.push({ level: "ok", msg: `data dir ${dataDir()} perms 0700/0600` });
    }
  } catch {
    L.push({ level: "info", msg: `data dir ${dataDir()} not created yet` });
  }

  // ---- Claude Code integration (read-only) ----
  const ccDir = claudeConfigDir();
  if (process.env.CLAUDE_CONFIG_DIR) L.push({ level: "info", msg: `CLAUDE_CONFIG_DIR=${ccDir} (set by you or a wrapper)` });
  if (process.env.CLAUDE_CODE_USE_VERTEX || process.env.ANTHROPIC_VERTEX_PROJECT_ID)
    L.push({ level: "info", msg: "Vertex AI detected: Vertex model ids are normalised for the price table. Claude Code's cost field is a list-price estimate; set costSource: \"transcript\" with your negotiated prices if they differ." });
  if (process.env.CLAUDE_CODE_USE_BEDROCK) L.push({ level: "info", msg: "Bedrock detected: model ids are normalised for the price table." });

  for (const mp of managedSettingsPaths()) {
    const m = readJson(mp);
    if (!m) continue;
    L.push({ level: "info", msg: `managed settings found: ${mp}` });
    if (m.disableAllHooks === true) L.push({ level: "fail", msg: "managed settings disableAllHooks=true: frugal hooks and status line cannot run" });
    if (m.allowManagedHooksOnly === true) L.push({ level: "fail", msg: "managed settings allowManagedHooksOnly=true: ask IT to add frugal's hooks to managed settings" });
    if (m.statusLine) L.push({ level: "warn", msg: "managed settings define a statusLine: yours may be overridden" });
    if (Array.isArray(m.allowedMcpServers)) L.push({ level: "warn", msg: "managed allowedMcpServers is set: the 'frugal' MCP server (frugal_fetch) must be on it" });
  }
  const mm = managedSettingsPaths()[0]!.replace("managed-settings.json", "managed-mcp.json");
  if (fs.existsSync(mm)) L.push({ level: "warn", msg: `${mm} exists: user MCP servers may be disabled, so frugal_fetch may be unavailable (compression still works)` });

  const settingsFiles = [path.join(ccDir, "settings.json"), path.join(cwd, ".claude", "settings.json"), path.join(cwd, ".claude", "settings.local.json")];
  let hasPrompt = false;
  let hasTool = false;
  let hasCompact = false;
  let statusCmd: string | undefined;
  for (const f of settingsFiles) {
    const s = readJson(f);
    if (!s) continue;
    if (hookCommands(s, "UserPromptSubmit").some((c) => c.includes("frugal") && c.includes("hook prompt"))) hasPrompt = true;
    if (hookCommands(s, "PostToolUse").some((c) => c.includes("frugal") && c.includes("tool-output"))) hasTool = true;
    if (hookCommands(s, "PreCompact").some((c) => c.includes("frugal") && c.includes("pre-compact"))) hasCompact = true;
    const sl = s.statusLine as { command?: unknown } | undefined;
    if (typeof sl?.command === "string") statusCmd = sl.command;
  }
  L.push(hasTool ? { level: "ok", msg: "PostToolUse hook registered (MCP compression)" } : { level: "warn", msg: "PostToolUse hook not found in settings: run `frugal init`" });
  L.push(hasPrompt ? { level: "ok", msg: "UserPromptSubmit hook registered (drift/bloat)" } : { level: "warn", msg: "UserPromptSubmit hook not found in settings: run `frugal init`" });
  L.push(hasCompact ? { level: "ok", msg: "PreCompact hook registered (keeps key facts through compaction)" } : { level: "info", msg: "PreCompact hook not found: run `frugal init` to keep key facts through compaction (optional)" });
  if (!statusCmd) L.push({ level: "warn", msg: "no statusLine configured: run `frugal init`" });
  else if (!statusCmd.includes("frugal")) L.push({ level: "warn", msg: "another statusLine command is configured: see `frugal init` for how to chain both" });
  else L.push({ level: "ok", msg: "statusLine uses frugal" });
  const userCfg = readJson(path.join(process.env.CLAUDE_CONFIG_DIR ?? os.homedir(), ".claude.json"));
  const projMcp = readJson(path.join(cwd, ".mcp.json"));
  const hasMcp =
    !!(userCfg?.mcpServers as Record<string, unknown> | undefined)?.frugal || !!(projMcp?.mcpServers as Record<string, unknown> | undefined)?.frugal;
  L.push(hasMcp ? { level: "ok", msg: "frugal MCP server (frugal_fetch) configured" } : { level: "warn", msg: "frugal MCP server not found (user or project scope): frugal_fetch unavailable" });
  L.push({ level: "info", msg: "settings in a wrapper's own --settings file can't be seen here; check them if a check above looks wrong" });

  const icon = { ok: "✓", warn: "!", fail: "✗", info: "·" } as const;
  return { text: L.map((l) => `${icon[l.level]} ${l.msg}`).join("\n"), ok: !L.some((l) => l.level === "fail") };
}
