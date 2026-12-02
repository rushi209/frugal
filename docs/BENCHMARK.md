# Benchmark: Claude Code with and without frugal

Measured on 2026-12-02 with Claude Code 2.1.334 and exact model IDs (`claude-sonnet-5-5`, `claude-opus-5-5`); every result file records the model that actually answered. Costs are the list-price estimates Claude Code reports (`total_cost_usd`), which include cache reads and writes.

## Summary

- **Where MCP tools return noisy payloads, frugal cut cost 17–35% per task with no loss of accuracy** (incident triage and runbook lookup, both models). Across all five MCP scenarios, including the ones where frugal had nothing to trim: Sonnet 5.5 $0.60 → $0.48 (**−20%**), answers correct 100% → 100%; Opus 5.5 $1.08 → $0.95 (**−12%**), answers correct 100% → 100%.
- **Where outputs are already lean, frugal stands aside.** On the real GitHub and DeepWiki servers it changed nothing (the payloads were under its 10% threshold or are left to Claude Code's own size limit), so those rows differ only by run-to-run noise.
- **On public agent benchmarks (MCPMark, Terminal-Bench 2.1, SWE-bench Verified) frugal never cost accuracy.** It solved as many tasks as the baseline, or more, on both models. These suites rarely produce the kind of output frugal trims (it changed 2 of about 680 tool outputs, both Bash terminal-noise cleanups), so their cost differences are noise, not savings, and we don't count them.

## 1. MCP-heavy tasks (own A/B harness)

Same task, same model, same MCP servers, run headless (`claude -p`) in isolated sessions, once without frugal (baseline) and once with frugal's hooks. Answers are scored against ground truth computed from the same data. Reproduce with `node bench/ab.mjs --model <id> --reps 3`.

![Mean cost per task, baseline vs frugal](benchmark.svg)

### Sonnet 5.5 (3 runs per variant)

| Scenario | Mean cost baseline → frugal | Median change | Input tokens (incl. cache) | Turns | Correct baseline / frugal | Tool output frugal sent |
|---|---|---|---|---|---|---|
| Incident triage (Jira + Datadog + Slack fixtures) | $0.308 → $0.201 (**−35%**) | −33% | 743k → 142k | 15.0 → 5.0 | 100% / 100% | 140kB → 77kB (changed in 3/3 runs) |
| Runbook lookup (Confluence fixture, HTML) | $0.105 → $0.076 (**−28%**) | −27% | 119k → 100k | 3.0 → 2.7 | 100% / 100% | 30kB → 16kB (changed in 3/3 runs) |
| GitHub issue search (real GitHub MCP) | $0.057 → $0.057 (**+0%**) | +0% | 101k → 101k | 3.0 → 3.0 | 100% / 100% | left untouched |
| Large docs read (real DeepWiki MCP) | $0.063 → $0.063 (**+0%**) | +0% | 136k → 136k | 4.0 → 4.0 | 100% / 100% | left untouched |
| Research (real DeepWiki + GitHub MCP) | $0.069 → $0.082 (**+20%**) | +0% | 106k → 171k | 4.0 → 5.7 | 100% / 100% | left untouched |
| **All scenarios** | $0.602 → $0.479 (**−20%**) | | | | | |

### Opus 5.5 (3 runs per variant)

| Scenario | Mean cost baseline → frugal | Median change | Input tokens (incl. cache) | Turns | Correct baseline / frugal | Tool output frugal sent |
|---|---|---|---|---|---|---|
| Incident triage (Jira + Datadog + Slack fixtures) | $0.489 → $0.404 (**−17%**) | −23% | 506k → 142k | 11.3 → 5.0 | 100% / 100% | 140kB → 77kB (changed in 3/3 runs) |
| Runbook lookup (Confluence fixture, HTML) | $0.211 → $0.158 (**−25%**) | −25% | 119k → 112k | 3.0 → 3.0 | 100% / 100% | 30kB → 16kB (changed in 3/3 runs) |
| GitHub issue search (real GitHub MCP) | $0.115 → $0.115 (**+0%**) | +0% | 101k → 101k | 3.0 → 3.0 | 100% / 100% | left untouched |
| Large docs read (real DeepWiki MCP) | $0.127 → $0.129 (**+2%**) | +2% | 136k → 137k | 4.0 → 4.0 | 100% / 100% | left untouched |
| Research (real DeepWiki + GitHub MCP) | $0.138 → $0.139 (**+1%**) | +1% | 107k → 107k | 4.0 → 4.0 | 100% / 100% | left untouched |
| **All scenarios** | $1.079 → $0.946 (**−12%**) | | | | | |

Notes:

- Rows where frugal left the output untouched are a control: any difference there is model variance. The Sonnet *Research* mean is pulled up by one long run; its median is unchanged.
- The incident and runbook fixtures are synthetic but shaped like real Jira, Datadog, Slack and Confluence REST payloads (`scripts/gen-fixtures.mjs`). GitHub and DeepWiki are the real servers.

## 2. Public agent benchmarks (no-harm check)

Public task suites, run with Claude Code 2.1.334 on `claude-sonnet-5-5` and `claude-opus-5-5`, one trial per task per variant, scored by each suite's own verifier. Terminal-Bench 2.1 (20 tasks) and SWE-bench Verified (10 tasks) ran in their Docker images through [Harbor](https://github.com/laude-institute/harbor) with `bench/harbor/frugal_agent.py`; both variants get the same Claude Code and the same frugal install, and only the frugal variant registers the hook. MCPMark ran its local filesystem and Postgres tasks (20) with a Claude Code agent. Raw per-task results: `bench/results/public-2026-12-02.json`.

![Total cost and tasks solved on public benchmarks, baseline vs frugal](benchmark-public.svg)

| Benchmark | Model | Tasks | Solved baseline → frugal | Total cost baseline → frugal | frugal hook calls | Outputs frugal changed |
|---|---|---|---|---|---|---|
| MCPMark | Sonnet 5.5 | 20 | 20 → 20 | $2.90 → $2.98 (+3%) | – | – |
| MCPMark | Opus 5.5 | 20 | 19 → 19 | $5.92 → $5.14 (−13%) | – | – |
| Terminal-Bench 2.1 | Sonnet 5.5 | 20 | 16 → 16 | $3.00 → $2.71 (−10%) | 98 | 0 |
| Terminal-Bench 2.1 | Opus 5.5 | 20 | 15 → 17 | $6.00 → $5.54 (−8%) | 121 | 1 |
| SWE-bench Verified | Sonnet 5.5 | 10 | 9 → 9 | $0.81 → $0.64 (−21%) | 70 | 1 |
| SWE-bench Verified | Opus 5.5 | 10 | 10 → 10 | $1.89 → $1.74 (−8%) | 98 | 0 |

How to read this:

- **Accuracy is the result here.** frugal solved the same number of tasks or more in every row. Where Opus did better with frugal on Terminal-Bench (`chess-best-move`, `gcode-to-text`), frugal had changed no output in those runs, so that is model variance too, not a frugal effect.
- **Cost differences are not savings.** frugal changed only 2 outputs in these runs, both Bash terminal-noise cleanups (29 KB → 0.8 KB on `path-tracing-reverse`, 1.4 KB → 0.2 KB on `django-13112`; both tasks solved in both variants), because these suites mostly read files (never touched) and print short command output. The cost gaps above come from run-to-run variance in how long the model works, so they aren't counted as frugal savings.
- MCPMark hook calls were counted per run (39 frugal runs, 289 hook calls, 0 outputs changed); the per-task call count isn't in the summary file.
- Errors are shared: `compile-compcert` and `schemelike-metacircular-eval` timed out at 40 min and `qemu-startup` failed to install its own packages, in both variants. On `dna-insert` Claude Code used its built-in fallback model (`claude-opus-4-8`) in both variants.

### Comparison: the caveman plugin

[caveman](https://github.com/JuliusBrussee/caveman) shortens Claude's *replies* by prompting; frugal shrinks *tool output*. They don't overlap, so we also ran MCPMark with caveman alone and with both:

| Model | Variant | Solved | Total cost vs baseline |
|---|---|---|---|
| Sonnet 5.5 | baseline | 20/20 | $2.90 (–) |
| Sonnet 5.5 | frugal | 20/20 | $2.98 (+3%) |
| Sonnet 5.5 | caveman | 19/20 | $3.09 (+6%) |
| Sonnet 5.5 | frugal-caveman | 20/20 | $2.94 (+1%) |

On these agentic tasks caveman's injected instructions cost about as much as its shorter replies saved, and it solved one task fewer. It targets chat-style answers, which this suite doesn't measure.

## Reproduce

```bash
npm ci && npm run build
node bench/ab.mjs --model claude-sonnet-5-5 --reps 3   # MCP A/B; GitHub scenarios need bench/github-mcp.sh
bench/rerun-local.sh                                  # MCPMark (needs an MCPMark checkout, see the script)
bench/rerun-harbor.sh                                 # Terminal-Bench 2.1 + SWE-bench Verified via Harbor
node bench/report.mjs --public bench/results/public-2026-12-02.json bench/results/ab-2026-12-02T02-50-40-220Z.json bench/results/ab-2026-12-02T02-56-34-367Z.json
```

Earlier runs made with an older Claude Code, whose `sonnet`/`opus` aliases resolved to older models, are kept in `bench/results/superseded/` and are not used here.

