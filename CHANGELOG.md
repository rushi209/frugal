# Changelog

## 0.2.0 (2026-12-03)

Driven by a real-world A/B on chat, issue-tracker and wiki MCP tools, where chat (markdown inside JSON) and dense issue JSON were left untouched by the lossless default and invisible in the report.

**Visibility**
- `frugal report` lists every MCP and Bash tool seen: calls, changed, bytes in/out, how many were left alone and why (small, saving under threshold, write result, file contents, paused, …), and the fetch-back rate.
- `frugal_fetch` calls are counted per tool. A tool whose shortened output is fetched back more than 30% of the time has its lossy rules paused automatically (lossless pruning continues).
- The footer says what changed: fields and list items removed, texts shortened, items ranked or summarized.
- `frugal explain`: dry run on one saved result, stage by stage, without changing anything.

**Compression**
- Per-tool, opt-in `itemMaxChars`: caps prose per record, including records inside one long markdown string, so later results never vanish. Lines with ids, URLs, dates, numbers with units, errors, stack traces or code are always kept.
- Per-tool `maxItems`.
- Threshold is now "at least 10% **or** at least 4 KB saved" (`minSavingPct`, `minSavingBytes`).
- Results of write tools (create/update/delete/send/comment/transition …) are never changed.
- Identical MCP results already in context become a pointer (`compress.dedupe`), with the same compaction-aware rules as Bash.

Benchmarks: [docs/BENCHMARK-0.2.md](docs/BENCHMARK-0.2.md). No accuracy loss in any variant on Sonnet 5.5 or Opus 5.5. Per-item caps: −8% / −11% per chat-search task. Ranking cut tool output by 55–62% but often cost more because the model fetched the full output back, so it is marked experimental.

**Local-model routing (opt-in per tool, `route`; experimental)**
- `rank`: local embeddings rank items by relevance to the request; the top `routing.topK` stay in full, the rest become headlines with ids and links. Order is kept and no item disappears.
- `summarize`: a local ~4B model turns long prose items into bullets, accepted only if every URL, id, hash, number and quoted/code string of the original appears in the summary.
- Time budget with fallback to the rules; loopback only; input redacted.
- `frugal setup-local [--yes]`: checks Ollama and memory, pulls missing models on request, times them, and suggests a config.

**Long sessions**
- `PreCompact` hook: tells Claude Code's compaction summary which facts to keep verbatim and saves a handoff draft. Optional `SessionStart` reinjection after compaction (`compaction.reinject`).
- `frugal handoff`: fixed template with commands that worked and links/ids; the local model may add Decisions and Open questions, and lines with unverifiable facts are dropped.
- Bloat note names what is large ("3 mcp__slack__search results ≈ 41%").
- `frugal pause` / `frugal resume`, shown in the status line.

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
