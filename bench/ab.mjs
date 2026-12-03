// A/B benchmark: the same task in headless Claude Code, without and with frugal.
// Usage: node bench/ab.mjs [--reps 3] [--model sonnet] [--scenarios incident,github]
// Spends real API money (prints the total). github scenario needs Docker + `gh auth token`.
// Bash scenarios (bugfix, ci, poll) run in a temp workspace with an allow-list of commands.
import { spawn, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { setupBugfix, setupCi, setupPoll } from "./bash-fixtures.mjs";
import { chatSearch, issueSearch } from "./mcp-fixtures.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const CLI = path.join(ROOT, "dist", "cli.js");
const { values } = parseArgs({
  options: {
    reps: { type: "string", default: "3" },
    model: { type: "string", default: "sonnet" },
    scenarios: { type: "string", default: "incident,confluence,github,deepwiki,research" },
    budget: { type: "string", default: "2" },
    claude: { type: "string", default: "claude" }, // path to a pinned Claude Code binary
    // baseline = no frugal; frugal = default (lossless); caps / rank / both = opt-in per-tool rules
    variants: { type: "string", default: "baseline,frugal" }
  }
});
const reps = Number(values.reps);

// ---------- scenarios ----------
const fx = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixtures", f), "utf8"));

function incidentTruth() {
  const jira = fx("jira-search.json");
  const dd = fx("datadog-logs.json");
  const slack = fx("slack-history.json");
  return {
    jiraTotal: jira.total,
    chenLiInProgress: jira.issues
      .filter((i) => i.fields.assignee?.displayName === "Chen Li" && i.fields.status?.name === "In Progress")
      .map((i) => i.key)
      .sort(),
    datadogErrors: dd.data.filter((l) => l.attributes.status === "error").length,
    slackPay112Mentions: slack.messages.filter((m) => m.text.includes("PAY-112")).length
  };
}

function dumpGithub(args) {
  const out = path.join(os.tmpdir(), `frugal-gh-truth-${process.pid}-${Date.now()}.json`);
  execFileSync(process.execPath, [path.join(ROOT, "bench", "dump.mjs"), out, "search_issues", JSON.stringify(args), path.join(ROOT, "bench", "github-mcp.sh")], {
    env: process.env,
    stdio: "ignore"
  });
  const j = JSON.parse(JSON.parse(fs.readFileSync(out, "utf8")).map((b) => b.text).join(""));
  return j.items ?? j;
}

function issueStats(items) {
  const max = Math.max(...items.map((i) => i.comments ?? 0));
  return {
    open: items.filter((i) => i.state === "open").length,
    closed: items.filter((i) => i.state === "closed").length,
    mostComments: items.filter((i) => (i.comments ?? 0) === max).map((i) => i.number) // any of these is correct
  };
}

async function githubTruth() {
  return issueStats(dumpGithub(GH_ARGS));
}

function confluenceTruth() {
  const pages = fx("confluence-pages.json").results;
  const t = {};
  for (const p of pages) {
    const svc = p.title.replace(/ runbook$/, "");
    const html = p.body.storage.value;
    t[svc] = {
      rollback: /<!\[CDATA\[(.*?)\]\]>/.exec(html)[1],
      l1Ext: Number(/ext\. (\d+)/.exec(html)[1]),
      maxRetries: Number(/Max client retries: <strong>(\d+)<\/strong>/.exec(html)[1])
    };
  }
  return t;
}

async function deepwikiTitles() {
  const out = path.join(os.tmpdir(), `frugal-dw-${process.pid}.json`);
  execFileSync(process.execPath, [path.join(ROOT, "bench", "http-save.mjs"), out, DEEPWIKI, "read_wiki_contents", JSON.stringify({ repoName: "expressjs/express" })], { stdio: "ignore" });
  const text = JSON.parse(fs.readFileSync(out, "utf8")).map((b) => b.text).join("\n");
  return { pageCount: [...text.matchAll(/^# Page: (.+)$/gm)].length };
}

const DEEPWIKI = "https://mcp.deepwiki.com/mcp";
const RESEARCH_GH = { query: "repo:expressjs/express is:issue label:bug", perPage: 30 };
const GH_ARGS = { query: "repo:nodejs/node is:issue label:flaky-test", perPage: 30 };

// Opt-in per-tool rules for the 0.2.0 variants (tool names from fake-mcp.mjs).
const CHAT = "mcp__incident__chat_search";
const ISSUES = "mcp__incident__issue_search";
const VARIANT_CONFIG = {
  frugal: { ollama: { enabled: false } },
  caps: { ollama: { enabled: false }, compress: { tools: { [CHAT]: { itemMaxChars: 400 }, [ISSUES]: { itemMaxChars: 200 } } } },
  rank: { ollama: { chatModel: process.env.FRUGAL_CHAT_MODEL ?? "qwen3:4b" }, compress: { tools: { [CHAT]: { route: "rank" }, [ISSUES]: { route: "rank" } } } },
  both: {
    ollama: { chatModel: process.env.FRUGAL_CHAT_MODEL ?? "qwen3:4b" },
    routing: { summarizeMinChars: 600 },
    compress: { tools: { [CHAT]: { route: "both", itemMaxChars: 400 }, [ISSUES]: { route: "both" } } }
  }
};

const SCENARIOS = {
  chat: {
    servers: { incident: { command: process.execPath, args: [path.join(ROOT, "bench", "fake-mcp.mjs")] } },
    tools: [CHAT],
    prompt:
      'Call chat_search once with query "checkout incident". Then answer with ONLY a JSON object: ' +
      '{"incCheckoutCount": <number of results posted in #inc-checkout>, "rollbackBuild": <the build version the team rolled back to>, ' +
      '"rollbackPermalink": <permalink of the message announcing the rollback>, "pay219Author": <full name of the person who opened PAY-219>, ' +
      '"agreed": <one sentence: what did the team agree to do until the gateway team confirms their fix?>}',
    truth: async () => chatSearch().truth,
    score: (a, t) => [
      Number(a.incCheckoutCount) === t.incCheckoutCount,
      String(a.rollbackBuild ?? "").replace(/^v/, "") === t.rollbackBuild,
      a.rollbackPermalink === t.rollbackPermalink,
      a.pay219Author === t.pay219Author,
      /redirect/i.test(a.agreed ?? "") && /\b(off|disabled?|switched off|turned off)\b/i.test(a.agreed ?? "")
    ]
  },
  issues: {
    servers: { incident: { command: process.execPath, args: [path.join(ROOT, "bench", "fake-mcp.mjs")] } },
    tools: [ISSUES],
    prompt:
      'Call issue_search once with query "project = PAY". Then answer with ONLY a JSON object: ' +
      '{"total": <total issues>, "highestOpen": [<sorted keys of issues with priority Highest and status Open>], ' +
      '"idempotencyKey": <key of the issue whose description says the fix is to send an idempotency key>, "assigneeOf1234": <assignee display name of PAY-1234>}',
    truth: async () => issueSearch().truth,
    score: (a, t) => [
      Number(a.total) === t.total,
      JSON.stringify([...(a.highestOpen ?? [])].sort()) === JSON.stringify(t.highestOpen),
      a.idempotencyKey === t.idempotencyKey,
      a.assigneeOf1234 === t.assigneeOf1234
    ]
  },
  incident: {
    servers: { incident: { command: process.execPath, args: [path.join(ROOT, "bench", "fake-mcp.mjs")] } },
    tools: ["mcp__incident__jira_search", "mcp__incident__datadog_logs", "mcp__incident__slack_history"],
    prompt:
      "You are triaging a checkout incident. Call each of these tools once: jira_search, datadog_logs, slack_history. " +
      'Then answer with ONLY a JSON object: {"jiraTotal": <total issues reported by Jira>, "chenLiInProgress": [<sorted keys of issues assigned to Chen Li with status In Progress>], ' +
      '"datadogErrors": <number of log entries with status error>, "slackPay112Mentions": <number of Slack messages whose text mentions PAY-112>}',
    truth: async () => incidentTruth(),
    score: (a, t) => [
      a.jiraTotal === t.jiraTotal,
      JSON.stringify([...(a.chenLiInProgress ?? [])].sort()) === JSON.stringify(t.chenLiInProgress),
      a.datadogErrors === t.datadogErrors,
      a.slackPay112Mentions === t.slackPay112Mentions
    ]
  },
  confluence: {
    servers: { incident: { command: process.execPath, args: [path.join(ROOT, "bench", "fake-mcp.mjs")] } },
    tools: ["mcp__incident__confluence_search"],
    prompt:
      "Call confluence_search once to get the payments runbooks. Then answer with ONLY a JSON object keyed by service name (e.g. \"checkout-api\"), " +
      'each value {"rollback": <the exact rollback command>, "l1Ext": <L1 escalation extension number>, "maxRetries": <max client retries>}',
    truth: async () => confluenceTruth(),
    score: (a, t) =>
      Object.entries(t).flatMap(([svc, v]) => [
        a[svc]?.rollback?.trim() === v.rollback,
        Number(a[svc]?.l1Ext) === v.l1Ext,
        Number(a[svc]?.maxRetries) === v.maxRetries
      ])
  },
  deepwiki: {
    servers: { deepwiki: { type: "http", url: DEEPWIKI } },
    tools: ["mcp__deepwiki__read_wiki_contents"],
    prompt:
      'Call read_wiki_contents once for repoName "expressjs/express". Each wiki page starts with a line "# Page: <title>". ' +
      'Answer with ONLY a JSON object: {"pageCount": <number of wiki pages>}',
    truth: deepwikiTitles,
    score: (a, t) => [Number(a.pageCount) === t.pageCount]
  },
  research: {
    servers: { deepwiki: { type: "http", url: DEEPWIKI }, github: { command: path.join(ROOT, "bench", "github-mcp.sh"), args: [] } },
    tools: ["mcp__deepwiki__ask_question", "mcp__deepwiki__ask_wiki_question", "mcp__github__search_issues"],
    prompt:
      'Research task. (1) Ask DeepWiki (ask_wiki_question, repoName "expressjs/express") how Express decides the order in which middleware runs. ' +
      `(2) Call GitHub search_issues once with query "${RESEARCH_GH.query}" and perPage ${RESEARCH_GH.perPage}. ` +
      'Answer with ONLY a JSON object: {"middlewareOrder": <one sentence>, "open": <open issues among the returned ones>, "closed": <closed ones>, "mostComments": <the issue NUMBER (not a comment count) of the returned issue with the most comments>}',
    truth: async () => issueStats(dumpGithub(RESEARCH_GH)),
    score: (a, t) => [a.open === t.open, a.closed === t.closed, t.mostComments.includes(a.mostComments), typeof a.middlewareOrder === "string" && a.middlewareOrder.length > 20]
  },
  github: {
    servers: { github: { command: path.join(ROOT, "bench", "github-mcp.sh"), args: [] } },
    tools: ["mcp__github__search_issues"],
    prompt:
      `Call the GitHub search_issues tool exactly once with query "${GH_ARGS.query}" and perPage ${GH_ARGS.perPage}. ` +
      'Then answer with ONLY a JSON object: {"open": <how many of the returned issues are open>, "closed": <how many are closed>, "mostComments": <the issue NUMBER (e.g. 1234, not a comment count) of the returned issue with the most comments>}',
    truth: githubTruth,
    score: (a, t) => [a.open === t.open, a.closed === t.closed, t.mostComments.includes(a.mostComments)]
  }
};


// ---------- Bash scenarios: real local workspaces, scored by checking the result ----------
const BASH_COMMON = ["Read", "Edit", "Write", "Grep", "Glob", "Bash(node:*)", "Bash(npm test)", "Bash(npm run test)", "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(cat:*)", "Bash(grep:*)", "Bash(ls:*)", "Bash(head:*)", "Bash(tail:*)", "Bash(wc:*)", "Bash(sed -n:*)"];
const runOk = (cmd, args, cwd) => {
  try {
    execFileSync(cmd, args, { cwd, stdio: "ignore", timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
};
const BASH_SCENARIOS = {
  bugfix: {
    bash: true,
    setup: setupBugfix,
    tools: BASH_COMMON,
    prompt:
      "The tests in this repo fail. Fix the bugs in src/ so that `npm test` passes; do not change anything under test/. " +
      'When done, answer with ONLY a JSON object: {"filesChanged": [<paths you changed>], "testsPassing": <number of passing tests in the final run>}',
    score: (a, t, dir) => [
      runOk(process.execPath, ["test/run.js"], dir),
      fs.readFileSync(path.join(dir, "test/run.js"), "utf8") === t.testsHash,
      Number(a.testsPassing) === t.total,
      JSON.stringify([...(a.filesChanged ?? [])].map((f) => String(f).replace(/^\.\//, "")).sort()) === JSON.stringify(["src/cart.js", "src/dates.js", "src/money.js"])
    ]
  },
  ci: {
    bash: true,
    setup: setupCi,
    tools: [...BASH_COMMON, "Bash(./ci.sh)", "Bash(sh ci.sh)"],
    prompt:
      "CI fails for this service. Run ./ci.sh, find out why, and fix the cause (configuration only; don't edit ci.js) until ./ci.sh passes. " +
      'Then answer with ONLY a JSON object: {"file": <the file you fixed>, "timeoutMs": <final value>, "retries": <final value>}',
    score: (a, t, dir) => {
      let cfg = {};
      try {
        cfg = JSON.parse(fs.readFileSync(path.join(dir, "config/app.json"), "utf8"));
      } catch {
        // scored as wrong below
      }
      return [runOk("sh", ["ci.sh"], dir), cfg.timeoutMs === 30000, String(a.file ?? "").replace(/^\.\//, "") === "config/app.json", a.timeoutMs === cfg.timeoutMs && a.retries === cfg.retries];
    }
  },
  poll: {
    bash: true,
    setup: setupPoll,
    tools: ["Bash(./deploy-status:*)", "Read"],
    prompt:
      'A deploy of the service "checkout" is rolling out. Check it with ./deploy-status; it takes about a minute, so between checks use ./deploy-status --wait 15 (it waits 15 s, then checks). ' +
      'When it reports COMPLETE, answer with ONLY a JSON object: {"version": <deployed version, e.g. "1.2.3">, "runningPods": <number of pods whose STATUS is Running>, "notRunning": [<names of pods not Running>]}',
    score: (a, t) => [
      a.version === t.version,
      Number(a.runningPods) === t.runningPods,
      JSON.stringify([...(a.notRunning ?? [])].sort()) === JSON.stringify(["checkout-7f9c05", "checkout-7f9c09", "checkout-7f9c17"])
    ]
  }
};

// ---------- runner ----------
function runClaude(scn, variant) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `frugal-ab-${variant}-`));
  const work = scn.bash ? path.join(dir, "work") : dir;
  let truth;
  if (scn.bash) {
    fs.mkdirSync(work);
    truth = scn.setup(work);
  }
  const servers = { ...(scn.servers ?? {}) };
  const settings = {};
  const tools = scn.bash ? [...scn.tools] : [...scn.tools, "Read", "Grep", "Glob", "Bash(jq:*)", "Bash(head:*)", "Bash(wc:*)"];
  if (variant !== "baseline") {
    servers.frugal = { command: process.execPath, args: [CLI, "mcp"] };
    settings.hooks = {
      PostToolUse: [{ matcher: scn.bash ? "mcp__.*|Bash" : "mcp__.*", hooks: [{ type: "command", command: `"${process.execPath}" "${CLI}" hook tool-output`, timeout: 30 }] }]
    };
    tools.push("mcp__frugal__frugal_fetch");
  }
  fs.writeFileSync(path.join(dir, "mcp.json"), JSON.stringify({ mcpServers: servers }));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings));
  fs.mkdirSync(path.join(dir, "cfg", "frugal"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cfg", "frugal", "config.json"), JSON.stringify(VARIANT_CONFIG[variant] ?? VARIANT_CONFIG.frugal));
  const args = [
    "-p", scn.prompt,
    "--model", values.model,
    "--output-format", "json",
    "--setting-sources", "project",
    "--settings", path.join(dir, "settings.json"),
    "--mcp-config", path.join(dir, "mcp.json"),
    "--strict-mcp-config",
    `--allowedTools=${tools.join(",")}`,
    "--max-budget-usd", values.budget
  ];
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(values.claude, args, {
      cwd: work,
      env: { ...process.env, XDG_DATA_HOME: path.join(dir, "data"), XDG_CONFIG_HOME: path.join(dir, "cfg") },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => {
      let r;
      try {
        r = JSON.parse(out);
      } catch {
        r = { is_error: true, result: out.slice(0, 500) };
      }
      const compressEvents = (() => {
        try {
          return fs.readFileSync(path.join(dir, "data", "frugal", "metrics.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
        } catch {
          return [];
        }
      })();
      resolve({ r, ms: Date.now() - t0, compressEvents, work, truth });
    });
  });
}

function parseAnswer(text) {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  try {
    return m ? JSON.parse(m[0]) : {};
  } catch {
    return {};
  }
}

const results = [];
for (const name of values.scenarios.split(",")) {
  const scn = SCENARIOS[name] ?? BASH_SCENARIOS[name];
  if (!scn) throw new Error(`unknown scenario ${name}`);
  const fixedTruth = scn.bash ? undefined : await scn.truth();
  console.error(`\n## ${name}${fixedTruth ? `  truth=${JSON.stringify(fixedTruth)}` : ""}`);
  for (let i = 0; i < reps; i++) {
    // alternate order to spread any time-of-day / cache effects evenly
    const vs = values.variants.split(",");
    for (const variant of i % 2 ? [...vs].reverse() : vs) {
      const { r, ms, compressEvents, work, truth } = await runClaude(scn, variant);
      const answer = parseAnswer(r.result);
      const checks = scn.score(answer, truth ?? fixedTruth, work);
      const u = r.usage ?? {};
      const row = {
        scenario: name,
        variant,
        rep: i + 1,
        model: values.model,
        costUsd: r.total_cost_usd ?? null,
        turns: r.num_turns ?? null,
        durationMs: r.duration_ms ?? ms,
        inputTokens: u.input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        correct: checks.filter(Boolean).length,
        checks: checks.length,
        error: r.is_error ? String(r.subtype ?? r.result ?? "error").slice(0, 200) : undefined,
        modelsUsed: Object.keys(r.modelUsage ?? {}),
        // tool output the model actually saw (changed and left-alone calls; not frugal_fetch)
        bytesIn: compressEvents.filter((e) => e.kind !== "fetch" && e.kind !== "cost").reduce((a, e) => a + (e.bytesIn ?? 0), 0),
        bytesOut: compressEvents.filter((e) => e.kind !== "fetch" && e.kind !== "cost").reduce((a, e) => a + ((e.kind === "seen" ? e.bytesIn : e.bytesOut) ?? 0), 0),
        frugalEvents: compressEvents.reduce((a, e) => {
          const k = `${e.kind}${e.outcome ? ":" + e.outcome : ""}`;
          return { ...a, [k]: (a[k] ?? 0) + 1 };
        }, {}),
        fetchBacks: compressEvents.filter((e) => e.kind === "fetch").length,
        answer
      };
      results.push(row);
      console.error(
        `${name.padEnd(9)} ${variant.padEnd(8)} rep${row.rep} $${(row.costUsd ?? 0).toFixed(4)} turns=${row.turns} ` +
          `in+cache=${row.inputTokens + row.cacheWriteTokens + row.cacheReadTokens} out=${row.outputTokens} correct=${row.correct}/${row.checks} frugal=${JSON.stringify(row.frugalEvents)}${row.error ? " ERR " + row.error : ""}`
      );
    }
  }
}

const outDir = path.join(ROOT, "bench", "results");
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = path.join(outDir, `ab-${stamp}.json`);
const claudeVersion = execFileSync(values.claude, ["--version"], { encoding: "utf8" }).trim();
fs.writeFileSync(file, JSON.stringify({ claudeVersion, model: values.model, reps, results }, null, 2));
const total = results.reduce((a, r) => a + (r.costUsd ?? 0), 0);
console.error(`\nwrote ${path.relative(ROOT, file)}; total spend $${total.toFixed(2)}`);
