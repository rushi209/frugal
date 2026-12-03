#!/usr/bin/env node
// frugal: a local copilot for your AI copilot. No data leaves your machine.
import { parseArgs } from "node:util";
import * as fs from "node:fs";
import { loadConfig } from "./config.js";
import { failOpen, parseJsonObject, readStdin } from "./io.js";
import { dataDir } from "./paths.js";
import { VERSION } from "./version.js";

const HELP = `frugal ${VERSION}: local-only cost helper for Claude Code

Usage:
  frugal hook tool-output     PostToolUse hook: shrink MCP tool output
  frugal hook prompt          UserPromptSubmit hook: drift and context warnings
  frugal hook pre-compact     PreCompact hook: tell the compaction summary which facts to keep
  frugal hook session-start   SessionStart hook: after compaction, restore saved facts (opt-in)
  frugal statusline           status line command: spend and context meter
  frugal mcp                  stdio MCP server providing frugal_fetch
  frugal handoff [--session <id>] [--transcript <path>]
  frugal report [--days 30]   spend, and every tool seen: changed, left alone (why), fetched back
  frugal explain [file|-] [--tool <name>] [--id <id>] [--query <text>] [--local] [--print]
                              dry run: what frugal would do to one tool result
  frugal pause [--minutes N]  pass all tool output through unchanged (no settings edit)
  frugal resume
  frugal setup-local [--yes]  check/pull the local models and time them on this machine
  frugal doctor               check config, Ollama, permissions, Claude Code setup
  frugal init                 print ready-to-run setup commands (never edits files)
  frugal init --settings      print your settings.json with frugal added (stdout only)
  frugal purge --yes          delete all frugal data (${"$"}XDG_DATA_HOME/frugal)
  frugal --version
`;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "hook": {
      const sub = rest[0];
      if (sub === "prompt") {
        return failOpen(1400, async () => {
          const input = parseJsonObject(await readStdin());
          if (!input) return undefined;
          const { handlePrompt } = await import("./hooks/prompt.js");
          return handlePrompt(input, loadConfig());
        });
      }
      if (sub === "tool-output") {
        return failOpen(25_000, async () => {
          const input = parseJsonObject(await readStdin());
          if (!input) return undefined;
          if (input.tool_name === "Bash") {
            const { handleBashOutput } = await import("./hooks/bashOutput.js");
            return handleBashOutput(input, loadConfig());
          }
          const { handleToolOutput } = await import("./hooks/toolOutput.js");
          return handleToolOutput(input, loadConfig());
        });
      }
      if (sub === "pre-compact") {
        // stdout becomes extra instructions for Claude Code's compaction summary
        return failOpen(20_000, async () => {
          const input = parseJsonObject(await readStdin());
          if (!input) return undefined;
          const { preCompact } = await import("./handoff.js");
          const t = await preCompact(input, loadConfig());
          return t ? t + "\n" : undefined;
        });
      }
      if (sub === "session-start") {
        return failOpen(2000, async () => {
          const input = parseJsonObject(await readStdin());
          if (!input) return undefined;
          const { sessionStart } = await import("./handoff.js");
          return sessionStart(input, loadConfig());
        });
      }
      process.stderr.write("usage: frugal hook <prompt|tool-output|pre-compact|session-start>\n");
      return 0; // never break Claude Code over a bad registration
    }
    case "statusline":
      return failOpen(2000, async () => {
        const input = parseJsonObject(await readStdin()) ?? {};
        const { renderStatus } = await import("./statusline.js");
        return renderStatus(input, loadConfig(), Date.now(), !process.env.NO_COLOR) + "\n";
      });
    case "mcp": {
      const { runMcpServer } = await import("./mcpServer.js");
      await runMcpServer();
      return 0;
    }
    case "handoff": {
      const { values } = parseArgs({ args: rest, options: { session: { type: "string" }, transcript: { type: "string" } } });
      const { handoff } = await import("./handoff.js");
      process.stdout.write((await handoff(loadConfig(), { session: values.session, transcript: values.transcript, cwd: process.cwd() })) + "\n");
      return 0;
    }
    case "report": {
      const { values } = parseArgs({ args: rest, options: { days: { type: "string", default: "30" } } });
      const days = Math.max(1, Math.min(366, Number.parseInt(values.days ?? "30", 10) || 30));
      const { report } = await import("./report.js");
      process.stdout.write(report(loadConfig(), days) + "\n");
      return 0;
    }
    case "explain": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { tool: { type: "string" }, id: { type: "string" }, query: { type: "string" }, local: { type: "boolean", default: false }, print: { type: "boolean", default: false } }
      });
      const file = positionals[0];
      if (!file && !values.id && process.stdin.isTTY) {
        process.stderr.write("usage: frugal explain <file|-> [--tool <name>] [--query <text>] [--local] [--print]  (or --id <frugal id>)\n");
        return 2;
      }
      const { explain } = await import("./explain.js");
      const stdin = !values.id && (!file || file === "-") ? await readStdin() : undefined;
      process.stdout.write((await explain(loadConfig(), { ...values, file, stdin })) + "\n");
      return 0;
    }
    case "pause": {
      const { values } = parseArgs({ args: rest, options: { minutes: { type: "string" } } });
      const { pause } = await import("./pause.js");
      const m = values.minutes ? Number.parseInt(values.minutes, 10) : undefined;
      process.stdout.write(pause(Number.isFinite(m) ? m : undefined) + "\n");
      return 0;
    }
    case "resume": {
      const { resume } = await import("./pause.js");
      process.stdout.write(resume() + "\n");
      return 0;
    }
    case "setup-local": {
      const { values } = parseArgs({ args: rest, options: { yes: { type: "boolean", default: false } } });
      const { setupLocal } = await import("./local.js");
      return setupLocal(loadConfig(), values.yes ?? false, (...s) => process.stdout.write(s.join("\n") + "\n"));
    }
    case "doctor": {
      const { doctor } = await import("./doctor.js");
      const r = await doctor();
      process.stdout.write(r.text + "\n");
      return r.ok ? 0 : 1;
    }
    case "init": {
      const { values } = parseArgs({ args: rest, options: { settings: { type: "boolean", default: false } } });
      const { initText, mergedSettingsText } = await import("./init.js");
      if (values.settings) {
        const r = mergedSettingsText();
        (r.ok ? process.stdout : process.stderr).write(r.text + "\n");
        return r.ok ? 0 : 1;
      }
      process.stdout.write(initText() + "\n");
      return 0;
    }
    case "purge": {
      const { values } = parseArgs({ args: rest, options: { yes: { type: "boolean", default: false } } });
      const dir = dataDir();
      if (!values.yes) {
        process.stdout.write(`This deletes everything in ${dir}. Re-run with --yes to confirm.\n`);
        return 1;
      }
      let st: fs.Stats | undefined;
      try {
        st = fs.lstatSync(dir);
      } catch {
        process.stdout.write("nothing to purge\n");
        return 0;
      }
      if (st.isSymbolicLink()) {
        process.stderr.write(`refusing: ${dir} is a symlink\n`);
        return 1;
      }
      fs.rmSync(dir, { recursive: true, force: true });
      process.stdout.write(`purged ${dir}\n`);
      return 0;
    }
    case "--version":
    case "-v":
    case "version":
      process.stdout.write(VERSION + "\n");
      return 0;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(HELP);
      return 0;
    default:
      process.stderr.write(`unknown command: ${cmd}\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`frugal: ${(e as Error).message}\n`);
    process.exitCode = 1;
  }
);
