- Node 22+, TypeScript strict, ESM. Run: npm ci && npm run lint && npm test
- Security rules in SECURITY.md (S1-S9) are release blockers. Never add network calls
  except through src/net.ts (loopback only). Never log prompt or tool content.
- Never import child_process / http / https / net / vm in src/ (ESLint enforces).
- Hooks and statusline must fail open (exit 0, no output on error). Wrap new entry points in failOpen().
- Zero runtime dependencies. Dev deps pinned exactly.
- Claude Code transcript format is internal: parse defensively, add a fixture for any new shape.
