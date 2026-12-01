# Changelog

## 0.1.0 (2026-12-01)

First release.

- `frugal hook tool-output`: a `PostToolUse` hook that removes noise from MCP tool output: nulls and empties, noise keys, duplicate API URLs, surrogate ids, all-zero counters, ANSI codes and whitespace. It works with any MCP transport and is lossless by default. Size caps (structural fit) and local summarization are opt-in.
- Bash output (same `PostToolUse` hook, matcher `mcp__.*|Bash`): exact repeats within a session become a pointer to the earlier result, which must still be in context (compaction-aware). Light terminal cleanup is applied, never to file contents.
- `frugal mcp`: stdio MCP server with `frugal_fetch`, which returns cached originals (redacted), paged.
- `frugal statusline`: today and month spend against `monthlyCap`, plus context size. Session costs are counted by increase only, with a transcript-based fallback priced from your own table. Vertex and Bedrock model ids are normalised.
- `frugal hook prompt`: topic drift (Ollama embeddings or keyword Jaccard) and context-bloat notes. Never blocks a prompt.
- `frugal handoff`, `report`, `doctor`, `init` and `purge`.
- Security: loopback-only networking (Ollama cloud models and remote-served aliases are refused), secret redaction, 0700/0600 storage with symlink refusal, fail-open hooks, zero runtime dependencies.
