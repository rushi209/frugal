# frugal

A local copilot for your AI copilot. frugal plugs into **Claude Code** through its hooks, status line and MCP config to cut wasted spend:

1. **Shrinks MCP tool output** (Jira, Datadog, Slack, …) before the paid model reads it, and can always return the original.
2. **Shows spend and context size** in the status line, with colours at 70% and 90% of your monthly cap.
3. **Detects topic drift and context bloat** on each prompt and suggests a fresh session.
4. **Writes a handoff note** so the fresh session starts with a short summary.

**No data leaves your machine.** frugal makes no network calls except, optionally, to a local [Ollama](https://ollama.com) on `127.0.0.1`. No telemetry, no update checks, no third-party models.

It never wraps, launches or patches Claude Code, never blocks a prompt, and never writes to your repo or your Claude Code settings. If frugal fails, Claude Code carries on as if it weren't installed.

## Install

Requires **Node 22 or later**. (Node 20 reached end of life in April 2026.)

```bash
npm install -g @frugalhq/frugal
frugal init      # prints snippets to paste; edits nothing
frugal doctor    # checks config, permissions, Ollama and your Claude Code setup
```

`frugal init` prints three things for you to paste:

```jsonc
// ~/.claude/settings.json (or $CLAUDE_CONFIG_DIR/settings.json)
{
  "hooks": {
    "PostToolUse": [
      { "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "frugal hook tool-output", "timeout": 30 }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "frugal hook prompt", "timeout": 5 }] }
    ]
  },
  "statusLine": { "type": "command", "command": "frugal statusline", "padding": 0 }
}
```

```bash
claude mcp add --scope user frugal -- frugal mcp   # provides frugal_fetch
```

If you already have a status line, `frugal init` prints a one-line `sh -c` command that runs both.

## How it works

### MCP output compression (`frugal hook tool-output`)

frugal is registered as a `PostToolUse` hook for `mcp__*` tools. Claude Code hands it each MCP result after the call. frugal returns a smaller version through `updatedMCPToolOutput`, and Claude Code passes that version to the model instead. Because this happens after the call, it works the same for **stdio, HTTP/SSE and wrapper- or admin-managed MCP servers**, and your MCP config stays as it is.

Outputs over `minBytes` (2 KB) go through these steps:

1. Parse JSON. Non-JSON text skips to step 6.
2. Drop `null`, `""`, `[]` and `{}`.
3. Drop noise keys: `avatarUrls`, `self`, `_links`, `iconUrl`, `expand`, `node_id`, `*_url` when an `html_url` sibling exists, plus your own `denyKeys`.
4. Apply the per-tool `keepFields` allow list, if configured.
5. Truncate arrays longer than 20 items, adding a `"…N more"` marker.
6. Strip ANSI codes and collapse whitespace.
7. Cap the result at `maxBytes` (12 KB).

On the test fixtures, Jira shrinks 90%, Datadog 82% and Slack 76%. If the output is still too large and `summarize: true` is set, the local model summarizes it (15 s timeout).

The compressed result ends with one line:

```
[frugal: compressed 116.6KB → 12.0KB. Full output: call frugal_fetch with id "<sha256>"]
```

`frugal_fetch` is served by `frugal mcp`, a tiny stdio MCP server. It returns the original output, paged for large outputs. Originals are kept for 24 h (`cache.ttlHours`), up to 200 MB.

Secrets are redacted before anything is cached, so `frugal_fetch` returns the original with secrets replaced by `[REDACTED:…]`. The compressed view the model sees is redacted too.

### Spend meter (`frugal statusline`)

```
frugal ▸ $12.40 today · $186/$250 month (74%) · ctx 88k
```

Where the cost comes from (`costSource`):

- **`auto`** (default): Claude Code's own `cost.total_cost_usd`. If that is missing, transcript token usage priced from your price table.
- **`transcript`**: always your price table. Use this when your company's negotiated rates differ from list price (common on Vertex AI or Bedrock).
- **`statusline`**: only Claude Code's figure.

Claude Code reports a *cumulative* cost per session on every refresh. frugal keeps the last value for each session and adds only the increase, so totals don't double-count. Vertex (`claude-…@20250929`) and Bedrock (`us.anthropic.…-v1:0`) model ids are mapped to plain ids before the price lookup.

### Drift and bloat (`frugal hook prompt`)

The first prompt of a session becomes its goal. Later prompts are compared to the goal and the last few on-topic prompts:

- **With Ollama:** cosine similarity of `nomic-embed-text` embeddings, threshold `driftThreshold`.
- **Without Ollama:** keyword Jaccard similarity, threshold `jaccardThreshold`.

Short follow-ups ("yes do it"), slash commands and `!` commands are ignored. A drift note shows at most once every 30 minutes. A bloat note shows when context passes `contextWarnTokens`, and again only after it grows by another 20%. The hook never blocks: it always exits 0 within its time budget (300 ms without Ollama, 1.5 s with it).

### Handoff (`frugal handoff`)

Prints a short summary of the current project's latest session: goal, files changed, open TODOs, recent progress and last error. With Ollama, the summary is at most 15 lines. It prints to stdout only.

```bash
frugal handoff                  # latest session for the current directory
frugal handoff --session <id>
```

### Other commands

| Command | What it does |
|---|---|
| `frugal report [--days 30]` | Spend per day, and bytes saved per MCP tool |
| `frugal doctor` | Read-only checks: Node version, config, permissions, Ollama, hooks/status line/MCP registration, managed-settings locks, Vertex/Bedrock |
| `frugal init` | Prints snippets to paste |
| `frugal purge --yes` | Deletes all frugal data |

## Using frugal behind a company wrapper

Many companies launch Claude Code through a wrapper that injects settings and credentials (for example, a unified key for Vertex-hosted models). frugal doesn't touch the wrapper, the key or the model route. Claude Code itself runs frugal's hooks, whatever launched it. Things to check, all of which `frugal doctor` reports:

- **`CLAUDE_CONFIG_DIR`**: if the wrapper moves Claude Code's config, run `frugal init` and `frugal doctor` *inside a wrapper session* so they look at the right directory. frugal reads transcript paths from Claude Code's hook input and never guesses them.
- **Managed settings** (`allowManagedHooksOnly`, `disableAllHooks`, `allowedMcpServers`, `managed-mcp.json`): if your admins lock these, ask them to allow frugal's hooks or the `frugal` MCP server. Compression keeps working even if `frugal_fetch` is blocked.
- **The wrapper's own `--settings` file** can't be inspected by frugal. If the wrapper sets a `statusLine`, use the chaining command from `frugal init`.
- **Pricing on Vertex**: Claude Code's cost figure is a list-price estimate. Set `costSource: "transcript"` and your rate card in `prices`.
- **Other agents** (opencode, Codex CLI, …) on the same key are not counted. The meter shows Claude Code spend only.

## Configuration

`~/.config/frugal/config.json` (`$XDG_CONFIG_HOME` is honoured). The file is optional, and unknown keys are an error.

```json
{
  "monthlyCap": 250,
  "currency": "USD",
  "costSource": "auto",
  "prices": {
    "default": { "inputPerMTok": 0, "outputPerMTok": 0, "cacheReadPerMTok": 0, "cacheWritePerMTok": 0 },
    "claude-opus": { "inputPerMTok": 0, "outputPerMTok": 0, "cacheReadPerMTok": 0, "cacheWritePerMTok": 0 }
  },
  "contextWarnTokens": 120000,
  "driftThreshold": 0.35,
  "jaccardThreshold": 0.08,
  "ollama": { "url": "http://127.0.0.1:11434", "chatModel": "qwen3:4b", "embedModel": "nomic-embed-text", "enabled": true },
  "compress": {
    "minBytes": 2048, "maxBytes": 12288, "maxArrayItems": 20, "summarize": false, "denyKeys": [],
    "tools": { "mcp__jira__*": { "keepFields": ["key", "summary", "status", "name", "assignee", "displayName", "updated"] } }
  },
  "cache": { "ttlHours": 24, "maxMB": 200 }
}
```

- Price keys match the model id by longest prefix, with `default` as the fallback. Prices default to 0, and frugal never ships guessed prices.
- `ollama.url` must be a loopback address, or frugal refuses to start.
- `ollama.chatModel` and `ollama.embedModel` can be any **local** Ollama model. Ollama cloud models (names like `gpt-oss:120b-cloud`) are refused, because the local Ollama sends their prompts to ollama.com. Local aliases of cloud models are detected and refused too, and `frugal doctor` reports them.
- `compress.tools` keys are exact MCP tool names or prefixes ending in `*`. `{"skip": true}` turns compression off for that tool.

## Data and privacy

Stored in `~/.local/share/frugal/` (`$XDG_DATA_HOME` is honoured). Directories are `0700` and files `0600`. Symlinks are refused.

| Path | Contents |
|---|---|
| `cache/<sha256>.json` | Redacted original tool outputs for `frugal_fetch` (TTL plus size cap) |
| `sessions/<id>.json` | Session goal (redacted), keywords and embedding (TTL) |
| `spend.json` | Per-session and per-day cost totals |
| `metrics.jsonl` | Numbers only: timestamp, kind, tool name, bytes, tokens, cost. No prompt or tool content. |

Secret patterns (AWS keys, GitHub/GitLab/Slack tokens, Google API keys, JWTs, `Bearer`/`Basic` auth, private key blocks, `password=`/`api_key=`/`secret=` values) are redacted before anything is cached, logged or sent to Ollama.

## Verifying a release

Releases are built by GitHub Actions from the tag, published to npm through trusted publishing (OIDC, so there is no stored npm token) with [provenance](https://docs.npmjs.com/generating-provenance-statements), and the GitHub release includes a CycloneDX SBOM and `SHA256SUMS`.

```bash
npm audit signatures                          # verifies npm provenance and registry signatures
sha256sum -c SHA256SUMS --ignore-missing      # after downloading the release assets
```

frugal has **zero runtime dependencies** (the package contains only `dist/`). Dev dependencies are pinned to exact versions and the lockfile is committed.

## Development

```bash
npm ci && npm run lint && npm test
```

Tests run offline. A guard in `test/setup.ts` makes any non-loopback `fetch` throw. The `frugal_fetch` integration test uses the official MCP SDK client against `frugal mcp`.

## Changes from the original v0.1 spec

- **Compression is done in a `PostToolUse` hook, not a stdio `mcp-proxy`.** The proxy only covered stdio servers you configure yourself. The hook covers remote HTTP servers (Atlassian, Datadog and Slack ship these) and servers injected by wrappers or admins. Because frugal no longer launches any process, there is no `child_process` anywhere in the code.
- **Zero runtime dependencies** instead of `@modelcontextprotocol/sdk`. The SDK brings in express, hono and others. `frugal mcp` implements the few JSON-RPC methods it needs, and the SDK is used in tests to check compatibility.
- Config: `proxy` is renamed `compress`. Added `costSource`, `jaccardThreshold` and `prices.*.cacheWritePerMTok`. `monthlyCap` defaults to 0 (unset), not 250.
- Requires Node 22 or later instead of 20.

## License

MIT
