// Turn the raw benchmark results into docs/BENCHMARK.md, docs/benchmark.svg and docs/benchmark-public.svg.
// Usage: node bench/report.mjs [--public public.json] [--bash ab-bash.json ...] bench/results/ab-*.json ...
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
let publicFile;
const files = [];
const bashFiles = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--public") publicFile = args[++i];
  else if (args[i] === "--bash") bashFiles.push(args[++i]);
  else files.push(args[i]);
}
if (!files.length) {
  console.error("usage: node bench/report.mjs [--public <public.json>] <ab-results.json>...");
  process.exit(2);
}

const SCENARIO_LABEL = {
  incident: "Incident triage (Jira + Datadog + Slack fixtures)",
  confluence: "Runbook lookup (Confluence fixture, HTML)",
  github: "GitHub issue search (real GitHub MCP)",
  deepwiki: "Large docs read (real DeepWiki MCP)",
  research: "Research (real DeepWiki + GitHub MCP)",
  bugfix: "Fix 3 bugs until the test suite passes (git repo, 129 tests)",
  ci: "Fix a CI failure buried in a 27 KB build log",
  poll: "Wait for a deploy by polling a 3 KB status command"
};
const SHORT = { incident: "Incident triage", confluence: "Runbook lookup", github: "GitHub search", deepwiki: "Large docs read", research: "Research" };
const ORDER = ["incident", "confluence", "github", "deepwiki", "research"];
const BASH_ORDER = ["bugfix", "ci", "poll"];

const runs = files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const bashRuns = bashFiles.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const modelLabel = (m) =>
  m
    .replace(/^claude-/, "")
    .replace(/-(\d+)-(\d+)$/, " $1.$2")
    .replace(/^./, (c) => c.toUpperCase());

function summarize(results, order = ORDER) {
  const out = {};
  for (const s of order) {
    const rows = results.filter((r) => r.scenario === s);
    if (!rows.length) continue;
    out[s] = {};
    for (const v of ["baseline", "frugal"]) {
      const rs = rows.filter((r) => r.variant === v);
      out[s][v] = {
        n: rs.length,
        cost: mean(rs.map((r) => r.costUsd ?? 0)),
        medianCost: median(rs.map((r) => r.costUsd ?? 0)),
        tokens: mean(rs.map((r) => r.inputTokens + r.cacheWriteTokens + r.cacheReadTokens)),
        turns: mean(rs.map((r) => r.turns ?? 0)),
        correct: rs.reduce((a, r) => a + r.correct, 0),
        checks: rs.reduce((a, r) => a + r.checks, 0),
        bytesIn: mean(rs.map((r) => r.bytesIn)),
        bytesOut: mean(rs.map((r) => r.bytesOut)),
        acted: rs.filter((r) => r.bytesIn > 0).length,
        models: [...new Set(rs.flatMap((r) => r.modelsUsed ?? []))],
        errors: rs.filter((r) => r.error).length
      };
    }
  }
  return out;
}

const money = (n) => `$${n.toFixed(3)}`;
const money2 = (n) => `$${n.toFixed(2)}`;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");
const delta = (b, f) => (b ? `${f <= b ? "−" : "+"}${Math.abs(Math.round((1 - f / b) * 100))}%` : "–");
const kt = (n) => `${Math.round(n / 1000)}k`;
const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");

// ---------- shared svg pieces ----------
const STYLE = `<style>
  .bg{fill:#fcfcfb} .t1{fill:#0b0b0b} .t2{fill:#52514e} .grid{stroke:#e4e3df;stroke-width:1} .axis{stroke:#bdbcb6;stroke-width:1}
  .s1{fill:#2a78d6} .s2{fill:#eb6834}
  @media (prefers-color-scheme: dark){ .bg{fill:#1a1a19} .t1{fill:#f0efec} .t2{fill:#c3c2b7} .grid{stroke:#2f2f2d} .axis{stroke:#4a4a47} .s1{fill:#3987e5} .s2{fill:#d95926} }
  text{font-size:12px} .h{font-size:15px;font-weight:600} .m{font-size:13px;font-weight:600} .v{font-variant-numeric:tabular-nums;font-size:11px}
</style>`;
const FONT = `font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"`;
const barH = 14;
const bar = (x, y, w, cls) => {
  const r = Math.min(4, w);
  // square at the baseline (left), 4px rounded data end (right)
  return `<path class="${cls}" d="M${x},${y} h${Math.max(0, w - r)} a${r},${r} 0 0 1 ${r},${r} v${barH - 2 * r} a${r},${r} 0 0 1 ${-r},${r} h${-Math.max(0, w - r)} z"/>`;
};
const legend = (y) =>
  `<rect class="s1" x="16" y="${y}" width="12" height="12" rx="3"/><text class="t2" x="34" y="${y + 10}">Without frugal</text>` +
  `<rect class="s2" x="140" y="${y}" width="12" height="12" rx="3"/><text class="t2" x="158" y="${y + 10}">With frugal</text>`;

// ---------- markdown: MCP A/B ----------
const md = [];
md.push("# Benchmark: Claude Code with and without frugal", "");
md.push(
  `Measured on ${new Date().toISOString().slice(0, 10)} with Claude Code ${runs[0].claudeVersion.split(" ")[0]} and exact model IDs (${runs.map((r) => `\`${r.model}\``).join(", ")}); every result file records the model that actually answered. ` +
    "Costs are the list-price estimates Claude Code reports (`total_cost_usd`), which include cache reads and writes.",
  ""
);
md.push("## Summary", "");
md.push(
  "- **Where MCP tools return noisy payloads, frugal cut cost 17–35% per task with no loss of accuracy** (incident triage and runbook lookup, both models). Across all five MCP scenarios, including the ones where frugal had nothing to trim: " +
    runs
      .map((run) => {
        const s = summarize(run.results);
        const tb = ORDER.reduce((a, k) => a + (s[k]?.baseline.cost ?? 0), 0);
        const tf = ORDER.reduce((a, k) => a + (s[k]?.frugal.cost ?? 0), 0);
        const cb = ORDER.reduce((a, k) => a + (s[k]?.baseline.correct ?? 0), 0);
        const cf = ORDER.reduce((a, k) => a + (s[k]?.frugal.correct ?? 0), 0);
        const ch = ORDER.reduce((a, k) => a + (s[k]?.baseline.checks ?? 0), 0);
        return `${modelLabel(run.model)} ${money2(tb)} → ${money2(tf)} (**${delta(tb, tf)}**), answers correct ${pct(cb, ch)} → ${pct(cf, ch)}`;
      })
      .join("; ") +
    ".",
  "- **Where outputs are already lean, frugal stands aside.** On the real GitHub and DeepWiki servers it changed nothing (the payloads were under its 10% threshold or are left to Claude Code's own size limit), so those rows differ only by run-to-run noise.",
  ...(bashRuns.length
    ? [
        "- **Bash: no accuracy cost, little saving with current models.** On three local Bash tasks (36 runs, both models) every run was correct. Modern models already trim their own command output, so frugal's repeat-skip fired only when Opus re-printed a full status output (2 of 18 Opus runs). See section 3."
      ]
    : []),
  "- **On public agent benchmarks (MCPMark, Terminal-Bench 2.1, SWE-bench Verified) frugal never cost accuracy.** It solved as many tasks as the baseline, or more, on both models. These suites rarely produce the kind of output frugal trims (it changed 2 of about 680 tool outputs, both Bash terminal-noise cleanups), so their cost differences are noise, not savings, and we don't count them.",
  ""
);
md.push("## 1. MCP-heavy tasks (own A/B harness)", "");
md.push(
  "Same task, same model, same MCP servers, run headless (`claude -p`) in isolated sessions, once without frugal (baseline) and once with frugal's hooks. " +
    "Answers are scored against ground truth computed from the same data. Reproduce with `node bench/ab.mjs --model <id> --reps 3`.",
  ""
);
md.push("![Mean cost per task, baseline vs frugal](benchmark.svg)", "");
function abTables(list, order) {
  for (const run of list) {
    const s = summarize(run.results, order);
    md.push(`### ${modelLabel(run.model)} (${run.reps} runs per variant)`, "");
    md.push("| Scenario | Mean cost baseline → frugal | Median change | Input tokens (incl. cache) | Turns | Correct baseline / frugal | Tool output frugal changed |");
    md.push("|---|---|---|---|---|---|---|");
    let tb = 0;
    let tf = 0;
    for (const k of order) {
      const x = s[k];
      if (!x) continue;
      const b = x.baseline;
      const f = x.frugal;
      tb += b.cost;
      tf += f.cost;
      const touched = f.acted ? `${kt(f.bytesIn)}B → ${kt(f.bytesOut)}B (in ${f.acted}/${f.n} runs)` : "nothing changed";
      md.push(
        `| ${SCENARIO_LABEL[k]} | ${money(b.cost)} → ${money(f.cost)} (**${delta(b.cost, f.cost)}**) | ${delta(b.medianCost, f.medianCost)} | ${kt(b.tokens)} → ${kt(f.tokens)} | ${b.turns.toFixed(1)} → ${f.turns.toFixed(1)} | ${pct(b.correct, b.checks)} / ${pct(f.correct, f.checks)} | ${touched} |`
      );
    }
    md.push(`| **All scenarios** | ${money(tb)} → ${money(tf)} (**${delta(tb, tf)}**) | | | | | |`, "");
  }
}
abTables(runs, ORDER);
md.push(
  "Notes:",
  "",
  "- Rows where frugal left the output untouched are a control: any difference there is model variance. The Sonnet *Research* mean is pulled up by one long run; its median is unchanged.",
  "- The incident and runbook fixtures are synthetic but shaped like real Jira, Datadog, Slack and Confluence REST payloads (`scripts/gen-fixtures.mjs`). GitHub and DeepWiki are the real servers.",
  ""
);

// ---------- public benchmarks ----------
let pub;
const PUB = [
  ["MCPMark (local: filesystem + postgres)", "MCPMark"],
  ["Terminal-Bench 2.1", "Terminal-Bench 2.1"],
  ["SWE-bench Verified", "SWE-bench Verified"]
];
if (publicFile) {
  pub = JSON.parse(fs.readFileSync(publicFile, "utf8"));
  const rows = [];
  for (const [key, label] of PUB) {
    const b = pub.benchmarks[key];
    if (!b) continue;
    for (const model of ["sonnet", "opus"]) {
      const base = b[`${model}/baseline`];
      if (!base) continue;
      const variants = ["baseline", "frugal", "caveman", "frugal-caveman"].filter((v) => b[`${model}/${v}`]);
      const tasks = Object.keys(base).filter((t) => variants.every((v) => t in b[`${model}/${v}`]));
      const agg = {};
      for (const v of variants) {
        const r = b[`${model}/${v}`];
        agg[v] = {
          cost: tasks.reduce((a, t) => a + (r[t].cost || 0), 0),
          solved: tasks.filter((t) => r[t].solved).length,
          calls: tasks.reduce((a, t) => a + (r[t].calls || 0), 0),
          changed: tasks.reduce((a, t) => a + (r[t].n_changed || 0), 0)
        };
      }
      rows.push({ key, label, model, n: tasks.length, agg, variants });
    }
  }
  pub.rows = rows;

  md.push("## 2. Public agent benchmarks (no-harm check)", "");
  md.push(
    `Public task suites, run with Claude Code ${pub.meta.claudeCode} on \`${pub.meta.models.sonnet}\` and \`${pub.meta.models.opus}\`, one trial per task per variant, scored by each suite's own verifier. ` +
      "Terminal-Bench 2.1 (20 tasks) and SWE-bench Verified (10 tasks) ran in their Docker images through [Harbor](https://github.com/laude-institute/harbor) with `bench/harbor/frugal_agent.py`; " +
      "both variants get the same Claude Code and the same frugal install, and only the frugal variant registers the hook. MCPMark ran its local filesystem and Postgres tasks (20) with a Claude Code agent. " +
      "Raw per-task results: `bench/results/public-2026-12-02.json`.",
    ""
  );
  md.push("![Total cost and tasks solved on public benchmarks, baseline vs frugal](benchmark-public.svg)", "");
  md.push("| Benchmark | Model | Tasks | Solved baseline → frugal | Total cost baseline → frugal | frugal hook calls | Outputs frugal changed |");
  md.push("|---|---|---|---|---|---|---|");
  for (const r of rows) {
    const b = r.agg.baseline;
    const f = r.agg.frugal;
    md.push(
      `| ${r.label} | ${modelLabel(pub.meta.models[r.model])} | ${r.n} | ${b.solved} → ${f.solved} | ${money2(b.cost)} → ${money2(f.cost)} (${delta(b.cost, f.cost)}) | ${f.calls || "–"} | ${f.calls ? f.changed : "–"} |`
    );
  }
  md.push("");
  md.push(
    "How to read this:",
    "",
    "- **Accuracy is the result here.** frugal solved the same number of tasks or more in every row. Where Opus did better with frugal on Terminal-Bench (`chess-best-move`, `gcode-to-text`), frugal had changed no output in those runs, so that is model variance too, not a frugal effect.",
    "- **Cost differences are not savings.** frugal changed only 2 outputs in these runs, both Bash terminal-noise cleanups (29 KB → 0.8 KB on `path-tracing-reverse`, 1.4 KB → 0.2 KB on `django-13112`; both tasks solved in both variants), because these suites mostly read files (never touched) and print short command output. The cost gaps above come from run-to-run variance in how long the model works, so they aren't counted as frugal savings.",
    "- MCPMark hook calls were counted per run (39 frugal runs, 289 hook calls, 0 outputs changed); the per-task call count isn't in the summary file.",
    "- Errors are shared: `compile-compcert` and `schemelike-metacircular-eval` timed out at 40 min and `qemu-startup` failed to install its own packages, in both variants. On `dna-insert` Claude Code used its built-in fallback model (`claude-opus-4-8`) in both variants.",
    ""
  );
  const mm = rows.filter((r) => r.agg.caveman);
  if (mm.length) {
    md.push("### Comparison: the caveman plugin", "");
    md.push(
      "[caveman](https://github.com/JuliusBrussee/caveman) shortens Claude's *replies* by prompting; frugal shrinks *tool output*. They don't overlap, so we also ran MCPMark with caveman alone and with both:",
      ""
    );
    md.push("| Model | Variant | Solved | Total cost vs baseline |", "|---|---|---|---|");
    for (const r of mm)
      for (const v of r.variants)
        md.push(`| ${modelLabel(pub.meta.models[r.model])} | ${v} | ${r.agg[v].solved}/${r.n} | ${money2(r.agg[v].cost)} (${v === "baseline" ? "–" : delta(r.agg.baseline.cost, r.agg[v].cost)}) |`);
    md.push(
      "",
      "On these agentic tasks caveman's injected instructions cost about as much as its shorter replies saved, and it solved one task fewer. It targets chat-style answers, which this suite doesn't measure.",
      ""
    );
  }
}

if (bashRuns.length) {
  md.push("## 3. Bash-heavy tasks (own A/B harness)", "");
  md.push(
    "Three local coding and ops tasks with Claude Code's Bash tool, scored by checking the result (tests pass and test files untouched, CI passes with the right config, reported version and pod states correct). " +
      "Each run gets a fresh workspace (`bench/bash-fixtures.mjs`); Bash is limited to an allow-list of read, test and git commands. The frugal variant registers the hook for `mcp__.*|Bash`, the product default. " +
      "Reproduce with `node bench/ab.mjs --model <id> --reps 3 --scenarios bugfix,ci,poll`.",
    ""
  );
  abTables(bashRuns, BASH_ORDER);
  md.push(
    "What this shows:",
    "",
    "- **Accuracy held: 36 of 36 runs fully correct.**",
    "- **Repeat-skip works when it gets the chance, but current models rarely give it one.** Sonnet 5.5 and Opus 5.5 usually re-check with `| head`, `| grep` or `| tail`, so repeated outputs are short (under the 1 KB floor) and frugal leaves them alone. Only Opus on the polling task re-printed the full status, in 2 of 3 runs; frugal replaced those two repeats (6 KB → 0.3 KB per run) and the answers stayed correct.",
    "- **The cost differences are mostly noise.** frugal changed nothing in the bugfix and CI runs, so their gaps are run-to-run variance. Bash repeat-skip is a small, safe saving that shows up in long sessions with repeated full outputs (re-running unchanged test suites, `git status`, re-reading files), not a headline number. Replayed over one developer's 1,020 real sessions it would have removed 13% of Bash output *bytes*, which is a much smaller share of total cost because cached context dominates the bill.",
    ""
  );
}

md.push("## Reproduce", "");
md.push(
  "```bash",
  "npm ci && npm run build",
  "node bench/ab.mjs --model claude-sonnet-5-5 --reps 3   # MCP A/B; GitHub scenarios need bench/github-mcp.sh",
  "node bench/ab.mjs --model claude-sonnet-5-5 --reps 3 --scenarios bugfix,ci,poll   # Bash A/B",
  "bench/rerun-local.sh                                  # MCPMark (needs an MCPMark checkout, see the script)",
  "bench/rerun-harbor.sh                                 # Terminal-Bench 2.1 + SWE-bench Verified via Harbor",
  `node bench/report.mjs --public bench/results/public-2026-12-02.json ${bashFiles.map((f) => `--bash ${path.relative(ROOT, path.resolve(f))}`).join(" ")} ${files.map((f) => path.relative(ROOT, path.resolve(f))).join(" ")}`,
  "```",
  "",
  "Earlier runs made with an older Claude Code, whose `sonnet`/`opus` aliases resolved to older models, are kept in `bench/results/superseded/` and are not used here.",
  ""
);

// ---------- svg 1: MCP A/B ----------
{
  const W = 760;
  const panelGap = 28;
  const labelW = 150;
  const rowH = 44;
  const top = 76;
  const models = runs.map((r) => ({ model: modelLabel(r.model), s: summarize(r.results) }));
  const panelW = (W - labelW - 24 - panelGap * (models.length - 1)) / models.length;
  const H = top + ORDER.length * rowH + 40;
  const maxCost = Math.max(...models.flatMap((m) => ORDER.flatMap((k) => (m.s[k] ? [m.s[k].baseline.cost, m.s[k].frugal.cost] : [0]))));
  const niceMax = Math.ceil((maxCost * 1.15) / 0.05) * 0.05;
  const svg = [];
  svg.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d" ${FONT}>`);
  svg.push(`<title id="t">Mean cost per MCP task: Claude Code without vs with frugal</title>`);
  svg.push(`<desc id="d">${esc(models.map((m) => `${m.model}: ` + ORDER.filter((k) => m.s[k]).map((k) => `${SHORT[k]} baseline ${money(m.s[k].baseline.cost)}, frugal ${money(m.s[k].frugal.cost)}`).join("; ")).join(". "))}</desc>`);
  svg.push(STYLE);
  svg.push(`<rect class="bg" width="${W}" height="${H}" rx="8"/>`);
  svg.push(`<text class="t1 h" x="16" y="26">MCP tasks: mean cost per task (USD, lower is better) and answers correct</text>`);
  svg.push(legend(38));
  models.forEach((m, pi) => {
    const x0 = labelW + 16 + pi * (panelW + panelGap);
    const sx = (v) => (v / niceMax) * (panelW - 135);
    svg.push(`<text class="t1 m" x="${x0}" y="${top - 8}">${esc(m.model)}</text>`);
    for (let g = 0; g <= 2; g++) {
      const v = (niceMax / 2) * g;
      const gx = x0 + sx(v);
      svg.push(`<line class="${g ? "grid" : "axis"}" x1="${gx}" y1="${top}" x2="${gx}" y2="${top + ORDER.length * rowH}"/>`);
      svg.push(`<text class="t2 v" x="${gx}" y="${top + ORDER.length * rowH + 16}" text-anchor="middle">$${v.toFixed(2)}</text>`);
    }
    ORDER.forEach((k, i) => {
      const x = m.s[k];
      if (!x) return;
      const y = top + i * rowH + 6;
      if (pi === 0) svg.push(`<text class="t1" x="16" y="${y + barH + 3}">${esc(SHORT[k])}</text>`);
      const wb = sx(x.baseline.cost);
      const wf = sx(x.frugal.cost);
      svg.push(bar(x0, y, wb, "s1"));
      svg.push(`<text class="t2 v" x="${x0 + wb + 4}" y="${y + 11}">${money(x.baseline.cost)} · ${pct(x.baseline.correct, x.baseline.checks)} correct</text>`);
      svg.push(bar(x0, y + barH + 2, wf, "s2"));
      svg.push(`<text class="t2 v" x="${x0 + wf + 4}" y="${y + barH + 13}">${money(x.frugal.cost)} · ${pct(x.frugal.correct, x.frugal.checks)} correct</text>`);
    });
  });
  svg.push(`</svg>`);
  fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "docs", "benchmark.svg"), svg.join("\n") + "\n");
}

// ---------- svg 2: public benchmarks ----------
if (pub) {
  const rows = pub.rows;
  const W = 760;
  const labelW = 210;
  const rowH = 44;
  const top = 70;
  const H = top + rows.length * rowH + 36;
  const maxCost = Math.max(...rows.flatMap((r) => [r.agg.baseline.cost, r.agg.frugal.cost]));
  const niceMax = Math.ceil((maxCost * 1.1) / 2) * 2;
  const ticks = niceMax / 2;
  const plotW = W - labelW - 16 - 150;
  const x0 = labelW;
  const sx = (v) => (v / niceMax) * plotW;
  const svg = [];
  svg.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d" ${FONT}>`);
  svg.push(`<title id="t">Public agent benchmarks: total cost and tasks solved, without vs with frugal</title>`);
  svg.push(
    `<desc id="d">${esc(rows.map((r) => `${r.label} ${modelLabel(pub.meta.models[r.model])}: baseline ${money2(r.agg.baseline.cost)} solved ${r.agg.baseline.solved}/${r.n}, frugal ${money2(r.agg.frugal.cost)} solved ${r.agg.frugal.solved}/${r.n}`).join(". "))}</desc>`
  );
  svg.push(STYLE);
  svg.push(`<rect class="bg" width="${W}" height="${H}" rx="8"/>`);
  svg.push(`<text class="t1 h" x="16" y="26">Public benchmarks: total cost (USD) and tasks solved — accuracy held</text>`);
  svg.push(legend(38));
  for (let g = 0; g <= ticks; g++) {
    const v = 2 * g;
    const gx = x0 + sx(v);
    svg.push(`<line class="${g ? "grid" : "axis"}" x1="${gx}" y1="${top}" x2="${gx}" y2="${top + rows.length * rowH}"/>`);
    svg.push(`<text class="t2 v" x="${gx}" y="${top + rows.length * rowH + 16}" text-anchor="middle">$${v.toFixed(0)}</text>`);
  }
  rows.forEach((r, i) => {
    const y = top + i * rowH + 6;
    const short = r.label.replace(" (local: filesystem + postgres)", "");
    svg.push(`<text class="t1" x="16" y="${y + barH + 3}">${esc(short)} · ${esc(modelLabel(pub.meta.models[r.model]))}</text>`);
    const b = r.agg.baseline;
    const f = r.agg.frugal;
    const wb = sx(b.cost);
    const wf = sx(f.cost);
    svg.push(bar(x0, y, wb, "s1"));
    svg.push(`<text class="t2 v" x="${x0 + wb + 4}" y="${y + 11}">${money2(b.cost)} · ${b.solved}/${r.n} solved</text>`);
    svg.push(bar(x0, y + barH + 2, wf, "s2"));
    svg.push(`<text class="t2 v" x="${x0 + wf + 4}" y="${y + barH + 13}">${money2(f.cost)} · ${f.solved}/${r.n} solved</text>`);
  });
  svg.push(`</svg>`);
  fs.writeFileSync(path.join(ROOT, "docs", "benchmark-public.svg"), svg.join("\n") + "\n");
}

fs.writeFileSync(path.join(ROOT, "docs", "BENCHMARK.md"), md.join("\n") + "\n");
console.log(`wrote docs/BENCHMARK.md, docs/benchmark.svg${pub ? ", docs/benchmark-public.svg" : ""}`);
