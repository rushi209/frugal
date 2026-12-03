# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through **GitHub's private vulnerability reporting**:
the repository's **Security** tab → **Report a vulnerability**. Do not open a public issue.

We aim to acknowledge reports within 3 working days and to ship a fix or mitigation for
confirmed high-severity issues within 14 days.

## Supported versions

| Version | Supported |
|---|---|
| 0.2.x | ✓ |
| 0.1.x | ✓ |

## Security design

frugal's release-blocking requirements (from the v0.1 spec, §7):

| # | Requirement | How it is enforced |
|---|---|---|
| S1 | No outbound network except loopback | All network I/O goes through `src/net.ts` (`loopbackFetch`), which refuses non-loopback URLs and redirects. ESLint bans `http`, `https`, `net`. `scripts/check-urls.mjs` fails CI on non-loopback URLs in `src/`. Tests run with a guard that throws on non-loopback `fetch`. Ollama cloud models, and local aliases Ollama serves remotely, are refused in config validation and checked again before each call, because the local daemon would forward the data to ollama.com. |
| S2 | Secret redaction before cache, logs, Ollama | `src/redact.ts`, applied to cached originals, session goals, handoff output and all Ollama inputs. Covered by fixture tests. |
| S3 | Never execute content | No `child_process`, `eval`, `Function` or `vm` anywhere in `src/` (ESLint rules plus a static test). frugal spawns no processes. |
| S4 | 0700/0600 permissions, symlinks refused | `src/paths.ts`: `O_NOFOLLOW`, `lstat` checks, atomic writes. Covered by tests. |
| S5 | Fail open | Hooks and the status line run in `failOpen()`: any error or timeout exits 0 with no output, so Claude Code keeps the original prompt or tool result. Covered by fault-injection tests. |
| S6 | Supply chain | Zero runtime dependencies. Exact-pinned dev dependencies, committed lockfile, `npm ci --ignore-scripts`, `npm audit --audit-level=high` in CI, GitHub Actions pinned by commit SHA. |
| S7 | Release integrity | Built in GitHub Actions from the tag behind an approval-gated `release` environment. Published with npm trusted publishing (OIDC, no long-lived npm token) and provenance. CycloneDX SBOM and SHA256SUMS attached to the release. |
| S8 | No telemetry, analytics or update checks | Code review plus the S1 controls. |
| S9 | Never modifies Claude Code config or repo files | `init` only reads and prints, including the merged settings it suggests; the user runs the printed commands. `doctor` only reads (tested). All writes stay inside frugal's data dir. |

## Threat notes

- Local-model routing (opt-in) sends redacted tool output to the loopback Ollama only. A local summary replaces original text only if every URL, id, hash, number and quoted/code string of the original appears in it; otherwise the original is kept.
- `frugal setup-local --yes` asks the local Ollama daemon to download models. frugal itself still talks only to loopback.

- Tool output is untrusted. frugal parses it as JSON or text only, never executes it, and the local summarization prompt tells the model to ignore instructions in the content.
- `frugal_fetch` ids are validated as 64 hex characters before any file access (no path traversal).
- Cached originals are redacted, so `frugal_fetch` never returns a secret that the redaction patterns recognise.
