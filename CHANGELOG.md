# Changelog

## 0.1.0 (unreleased)

First release.

- `frugal hook tool-output`: a `PostToolUse` hook that compresses MCP tool output (prune nulls, empties and noise keys, per-tool allow lists, array truncation, ANSI/whitespace cleanup, byte cap, optional local summarization). It works with any MCP transport.
- `frugal mcp`: stdio MCP server with `frugal_fetch`, which returns cached originals (redacted), paged.
- `frugal statusline`: today and month spend against `monthlyCap`, plus context size. Session costs are counted by increase only, with a transcript-based fallback priced from your own table. Vertex and Bedrock model ids are normalised.
- `frugal hook prompt`: topic drift (Ollama embeddings or keyword Jaccard) and context-bloat notes. Never blocks a prompt.
- `frugal handoff`, `report`, `doctor`, `init` and `purge`.
- Security: loopback-only networking (Ollama cloud models and remote-served aliases are refused), secret redaction, 0700/0600 storage with symlink refusal, fail-open hooks, zero runtime dependencies.
