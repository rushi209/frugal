// `frugal init`: prints config snippets. Never edits any file (S9).
import { claudeConfigDir, configPath } from "./paths.js";
import * as path from "node:path";

export const CHAIN =
  "sh -c 'in=$(cat); a=$(printf %s \"$in\" | YOUR_EXISTING_COMMAND); b=$(printf %s \"$in\" | frugal statusline); printf \"%s  %s\\n\" \"$a\" \"$b\"'";

export function initText(): string {
  const settings = {
    hooks: {
      PostToolUse: [{ matcher: "mcp__.*|Bash", hooks: [{ type: "command", command: "frugal hook tool-output", timeout: 30 }] }],
      UserPromptSubmit: [{ hooks: [{ type: "command", command: "frugal hook prompt", timeout: 5 }] }]
    },
    statusLine: { type: "command", command: "frugal statusline", padding: 0 }
  };
  const cc = claudeConfigDir();
  return [
    "frugal init: paste these yourself. frugal never edits your files.",
    "",
    `1) Claude Code settings: merge into ${path.join(cc, "settings.json")}`,
    "   (or a project's .claude/settings.json)",
    "",
    JSON.stringify(settings, null, 2),
    "",
    "2) frugal_fetch MCP server (lets Claude get the full original output back):",
    "",
    "   claude mcp add --scope user frugal -- frugal mcp",
    "",
    "   or in a project's .mcp.json:",
    "",
    JSON.stringify({ mcpServers: { frugal: { type: "stdio", command: "frugal", args: ["mcp"] } } }, null, 2),
    "",
    "3) Already have a status line? Chain both (stdin is passed to each):",
    "",
    `   "command": ${JSON.stringify(CHAIN)}`,
    "",
    `4) Optional config: ${configPath()}`,
    "",
    JSON.stringify({ monthlyCap: 250, prices: { default: { inputPerMTok: 0, outputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0 } } }, null, 2),
    "",
    "   Fill prices from your company's rate card. frugal never guesses prices.",
    "",
    "Using a company wrapper around Claude Code? If it sets CLAUDE_CONFIG_DIR, run `frugal init`",
    "inside a wrapper session so the path above is right. Then run `frugal doctor` to check."
  ].join("\n");
}
