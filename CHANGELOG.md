# Changelog

## 0.1.1 (2026-12-03)

- `frugal init` now reads your settings and prints ready-to-run commands instead of snippets to paste: one command merges frugal into `settings.json` (with a backup, keeping an existing status line alongside frugal's), one adds the MCP server. Steps already done are skipped. New `frugal init --settings` prints the merged file. frugal still never writes Claude Code's config itself (S9).

## 0.1.0 (2026-12-02)

First release. Benchmarks on Claude Code 2.1.334 with Sonnet 5.5 and Opus 5.5 (MCP and Bash A/B, MCPMark, Terminal-Bench 2.1, SWE-bench Verified): [docs/BENCHMARK.md](docs/BENCHMARK.md).

- `frugal hook tool-output`: a `PostToolUse` hook that removes noise from MCP tool output: nulls and empties, noise keys, duplicate API URLs, surrogate ids, all-zero counters, ANSI codes and whitespace. It works with any MCP transport and is lossless by default. Size caps (structural fit) and local summarization are opt-in.
- Bash output (same `PostToolUse` hook, matcher `mcp__.*|Bash`): exact repeats within a session become a pointer to the earlier result, which must still be in context (compaction-aware). Light terminal cleanup is applied, never to file contents.
- `frugal mcp`: stdio MCP server with `frugal_fetch`, which returns cached originals (redacted), paged.
- `frugal statusline`: today and month spend against `monthlyCap`, plus context size. Session costs are counted by increase only, with a transcript-based fallback priced from your own table. Vertex and Bedrock model ids are normalised.
- `frugal hook prompt`: topic drift (Ollama embeddings or keyword Jaccard) and context-bloat notes. Never blocks a prompt.
- `frugal handoff`, `report`, `doctor`, `init` and `purge`.
- Security: loopback-only networking (Ollama cloud models and remote-served aliases are refused), secret redaction, 0700/0600 storage with symlink refusal, fail-open hooks, zero runtime dependencies.
