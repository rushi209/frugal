// 0.2.0: visibility (every call recorded, fetch-back), per-item caps, write-tool guard, MCP repeat,
// pause, local routing (rank + verified summaries), compaction hooks, explain.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { capProse, newStats, pruneText, splitRecords } from "../src/compress.js";
import { isWriteTool } from "../src/hooks/toolOutput.js";
import { factsOf, findItems, headline, routeText, verifySummary } from "../src/route.js";
import { readMetrics } from "../src/metrics.js";
import { handleRpc } from "../src/mcpServer.js";
import { report } from "../src/report.js";
import { compactionInstructions, verifiedLines } from "../src/handoff.js";
import { bloatReason } from "../src/hooks/prompt.js";
import { DEFAULTS, validateConfig, type Config } from "../src/config.js";
import { FIX, run, tmpEnv, type Env } from "./helpers.js";
import { extractFacts } from "../src/transcript.js";

const PROSE =
  "We looked at the retry behaviour again today and the consensus is that the backoff is too aggressive for the batch jobs, which tend to pile up behind each other when the upstream is slow, so we should probably revisit the whole approach after the release and write down what we learned in the wiki for the next person. ";

/** Chat-search style result: one markdown string inside JSON, 20 hits. */
function slackLike(n = 20): string {
  const hits = Array.from({ length: n }, (_, i) =>
    [
      `## Result ${i + 1}`,
      `Channel: #payments (C0${1000 + i}ABCD)`,
      `From: user${i} (U0${2000 + i}XYZ)`,
      `Ts: 17646${String(i).padStart(5, "0")}.123456`,
      `Permalink: https://example.slack.com/archives/C0${1000 + i}ABCD/p17646${i}`,
      PROSE.repeat(3) + (i === 13 ? "The magic word is pineapple." : "")
    ].join("\n")
  );
  return JSON.stringify({ ok: true, messages: `# Search results for "retry backoff"\n\n${hits.join("\n\n")}` });
}

describe("per-item caps and the accuracy guard", () => {
  it("splits a markdown search result into records", () => {
    const text = (JSON.parse(slackLike()) as { messages: string }).messages;
    expect(splitRecords(text).length).toBe(21); // header + 20 hits
  });

  it("caps prose per record: every record and every fact line survive", () => {
    const st = newStats();
    const out = pruneText(slackLike(), { maxBytes: 0, maxArrayItems: 0, denyKeys: [], itemMaxChars: 200, stats: st });
    expect(out.length).toBeLessThan(slackLike().length * 0.5);
    for (let i = 0; i < 20; i++) {
      expect(out).toContain(`Result ${i + 1}`);
      expect(out).toContain(`C0${1000 + i}ABCD`);
      expect(out).toContain(`https://example.slack.com/archives/C0${1000 + i}ABCD/p17646${i}`);
    }
    expect(st.strings).toBe(20);
  });

  it("fact lines (ids, URLs, errors, code) are never shortened", () => {
    const t = ["Some narrative text that goes on. ".repeat(20), "Error: connection refused at db-7", "see https://x.test/a", "```", "const x = 1;", "```"].join("\n");
    const c = capProse(t, 50);
    expect(c.text).toContain("Error: connection refused at db-7");
    expect(c.text).toContain("https://x.test/a");
    expect(c.text).toContain("const x = 1;");
    expect(c.cut).toBeGreaterThan(0);
  });

  it("lossless mode counts removed fields and items", () => {
    const st = newStats();
    pruneText(JSON.stringify({ a: null, b: [], c: { d: "" }, e: [1, null, {}], self: "x", keep: "y" }), { maxBytes: 0, maxArrayItems: 0, denyKeys: [], stats: st });
    expect(st.fields).toBe(5); // a, b, c.d, then c (now empty), self
    expect(st.items).toBe(2); // null, {}
  });
});

describe("write tools", () => {
  it.each([
    ["mcp__atlassian__createJiraIssue", true],
    ["mcp__atlassian__addCommentToJiraIssue", true],
    ["mcp__slack__slack_send_message", true],
    ["mcp__atlassian__transitionJiraIssue", true],
    ["mcp__atlassian__searchJiraIssuesUsingJql", false],
    ["mcp__atlassian__getJiraIssue", false],
    ["mcp__slack__slack_search_messages", false],
    ["mcp__github__list_comments", false],
    ["mcp__atlassian__atlassianUserInfo", false]
  ])("%s → %s", (tool, w) => expect(isWriteTool(tool)).toBe(w));
});

describe("hook: every call is recorded", () => {
  let env: Env;
  beforeEach(() => {
    env = tmpEnv();
  });
  const hook = (tool: string, text: string, extra: Record<string, unknown> = {}) =>
    run(["hook", "tool-output"], JSON.stringify({ tool_name: tool, tool_response: [{ type: "text", text }], ...extra }), env);
  const events = () => readMetrics();

  it("small, low-gain and write results are left alone and recorded with the reason", () => {
    expect(hook("mcp__x__search", "short").stdout).toBe("");
    const dense = JSON.stringify(Array.from({ length: 60 }, (_, i) => ({ key: `P-${i}`, summary: `Issue number ${i} about things`, status: "Open" })));
    expect(hook("mcp__x__search", dense).stdout).toBe("");
    expect(hook("mcp__x__createIssue", JSON.stringify({ a: null, ...JSON.parse(`{"b":"${"x".repeat(5000)}"}`) })).stdout).toBe("");
    const outcomes = events().map((e) => `${e.kind}:${e.outcome}`);
    expect(outcomes).toEqual(["seen:small", "seen:low-gain", "seen:write"]);
  });

  it("per-tool itemMaxChars compresses a chat-search result; footer says what changed", () => {
    env = tmpEnv({ ollama: { enabled: false }, compress: { tools: { "mcp__slack__*": { itemMaxChars: 200 } } } });
    const r = hook("mcp__slack__slack_search_messages", slackLike());
    const out = JSON.parse(r.stdout) as { hookSpecificOutput: { updatedMCPToolOutput: { text: string }[] } };
    const text = out.hookSpecificOutput.updatedMCPToolOutput[0]!.text;
    expect(text).toMatch(/shortened prose in 20 texts \(ids, links, dates, errors and code kept\)/);
    expect(text).toContain("Result 20");
    expect(events().at(-1)).toMatchObject({ kind: "compress", outcome: "capped", strings: 20 });
  });

  it("an identical result already in context becomes a pointer", () => {
    const transcript = path.join(env.home, "t.jsonl");
    fs.writeFileSync(transcript, "{}\n");
    const big = JSON.stringify({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, title: `T${i}`, body: "lorem ipsum ".repeat(10), empty: null, labels: [], extra: {}, note: "" })) });
    const extra = { session_id: "s1", transcript_path: transcript };
    expect(hook("mcp__x__search", big, extra).stdout).toContain("compressed");
    const second = hook("mcp__x__search", big, extra).stdout;
    expect(second).toContain("identical to an earlier search result");
    expect(events().at(-1)).toMatchObject({ outcome: "repeat" });
    fs.appendFileSync(transcript, '{"type":"system","subtype":"compact_boundary"}\n');
    expect(hook("mcp__x__search", big, extra).stdout).not.toContain("identical"); // compacted: show it again
  });

  it("pause passes everything through; resume turns it back on", () => {
    const big = JSON.stringify({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, empty: null, also: [], title: `T${i}` })) });
    expect(run(["pause"], "", env).stdout).toContain("paused");
    expect(hook("mcp__x__search", big).stdout).toBe("");
    expect(events().at(-1)).toMatchObject({ outcome: "paused" });
    run(["resume"], "", env);
    expect(hook("mcp__x__search", big).stdout).toContain("compressed");
  });

  it("report lists untouched tools with the reason and the fetch-back rate", () => {
    const big = JSON.stringify({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, empty: null, also: [], title: `T${i}` })) });
    const out = hook("mcp__x__search", big).stdout;
    const id = /id \\"([0-9a-f]{64})/.exec(out)![1]!;
    hook("mcp__y__lookup", "x".repeat(5000));
    handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "frugal_fetch", arguments: { id } } });
    const rep = report(DEFAULTS, 7);
    expect(rep).toMatch(/mcp__x__search\s+1\s+1 .* 1 \(100%\)/);
    expect(rep).toMatch(/mcp__y__lookup\s+1\s+0 .* 1 saving under threshold/);
  });
});

describe("local routing", () => {
  let server: http.Server;
  let url = "";
  let chatReply = "";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "qwen3:4b" }, { name: "nomic-embed-text:latest" }] }));
        if (req.url === "/api/embed") {
          const j = JSON.parse(body) as { input: string[] };
          return res.end(JSON.stringify({ embeddings: j.input.map((t) => (/pineapple/i.test(t) ? [1, 0] : [0.2, 1])) }));
        }
        if (req.url === "/api/chat") return res.end(JSON.stringify({ message: { content: chatReply } }));
        res.statusCode = 404;
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => {
    server.close();
  });
  const cfg = (): Config => validateConfig({ ollama: { url }, routing: { topK: 2, budgetMs: 8000, summarizeMinChars: 300, maxSummaries: 4 } });

  it("rank: keeps original order, top items in full, the rest as headlines with ids and links", async () => {
    const issues = Array.from({ length: 6 }, (_, i) => ({ key: `PROJ-${i}`, summary: i === 4 ? "pineapple outage" : `issue ${i}`, url: `https://x.test/PROJ-${i}`, description: PROSE }));
    const r = await routeText(JSON.stringify({ issues }), "rank", "what happened with pineapple", cfg(), Date.now() + 8000);
    expect(r).toBeDefined();
    const out = JSON.parse(r!.text) as { issues: Record<string, unknown>[] };
    expect(out.issues.map((x) => x.key)).toEqual(issues.map((x) => x.key));
    expect(out.issues[4]!.description).toBe(PROSE);
    expect(out.issues.filter((x) => x._frugal).length).toBe(4);
    expect(out.issues[0]).toMatchObject({ key: "PROJ-0", url: "https://x.test/PROJ-0" });
    expect(r!.stats).toMatchObject({ ranked: 2, headlines: 4 });
  });

  it("summarize: a summary that drops a fact is rejected, one that keeps them is used", async () => {
    const item = `Deploy of build 4821 failed at https://ci.test/run/77 with code 137. ${PROSE.repeat(2)}`;
    const text = JSON.stringify({ pages: [{ title: "a", body: item }, { title: "b", body: "short" }, { title: "c", body: "short" }] });
    chatReply = "- Deploy failed with code 137";
    let r = await routeText(text, "summarize", "", cfg(), Date.now() + 8000);
    expect(r).toBeUndefined(); // rejected: build number and URL missing
    chatReply = "- Deploy of build 4821 failed (code 137): https://ci.test/run/77\n- Retry backoff to be revisited after release";
    r = await routeText(text, "summarize", "", cfg(), Date.now() + 8000);
    expect(r!.stats.summarized).toBe(1);
    expect(r!.text).toContain("facts verified".slice(0, 0) + "ids, numbers and links checked");
  });

  it("rank works on markdown inside JSON; headlines keep channel, author, links and issue keys", async () => {
    const r = await routeText(slackLike(), "rank", "the magic word pineapple", cfg(), Date.now() + 8000);
    const msgs = (JSON.parse(r!.text) as { messages: string }).messages;
    const recs = msgs.split(/\n(?=## Result)/);
    expect(recs.find((x) => x.startsWith("## Result 14\n"))).toContain("pineapple");
    const head = recs.find((x) => x.startsWith("## Result 3\n"))!;
    expect(head).toContain("Channel: #payments (C01002ABCD)");
    expect(head).toContain("https://example.slack.com/archives/C01002ABCD/p176462");
    expect(head).toContain("headline only");
    expect(head).not.toContain("retry behaviour");
  });

  it("headlines look inside containers like Jira's fields", () => {
    expect(headline({ key: "P-1", fields: { summary: "s", status: { name: "Open" }, priority: { name: "High" }, description: "long" } })).toMatchObject({
      key: "P-1",
      fields: { summary: "s", status: "Open", priority: "High" }
    });
  });

  it("helpers: items, headlines, facts", () => {
    expect(findItems(JSON.stringify({ a: { b: [{ x: 1 }, { x: 2 }, { x: 3 }] } }))?.kind).toBe("json");
    expect(headline({ key: "P-1", title: "t", body: "long", status: { name: "Done" } })).toMatchObject({ key: "P-1", title: "t", status: "Done" });
    expect(factsOf('see https://a.test/x and PROJ-12, sha 1a2b3c4d, "quoted text"')).toEqual(
      expect.arrayContaining(["https://a.test/x", "PROJ-12", "1a2b3c4d", "quoted text"])
    );
    expect(verifySummary("PROJ-1 at https://a.test", "PROJ-1 https://a.test")).toBe(true);
  });
});

describe("compaction and handoff", () => {
  it("PreCompact instructions carry goal, files, commands and links", () => {
    const facts = extractFacts(path.join(FIX, "transcript-basic.jsonl"));
    const t = compactionInstructions(facts);
    expect(t).toContain("Session goal: Fix the checkout retry bug");
    expect(t).toContain("src/ledger/backoff.ts");
    expect(t.length).toBeLessThan(10_000);
    expect(t).not.toContain("ghp_abcdefghijklmnop");
  });

  it("pre-compact hook prints instructions and saves a handoff; session-start reinjects only when enabled", () => {
    let env = tmpEnv({ ollama: { enabled: false } });
    const input = { session_id: "abc", transcript_path: path.join(FIX, "transcript-basic.jsonl"), trigger: "auto" };
    const r = run(["hook", "pre-compact"], JSON.stringify(input), env);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("keep these facts verbatim");
    expect(fs.existsSync(path.join(env.data, "frugal", "handoffs", "abc.md"))).toBe(true);
    const start = { session_id: "abc", source: "compact" };
    expect(run(["hook", "session-start"], JSON.stringify(start), env).stdout).toBe("");
    const data = env.data;
    env = tmpEnv({ ollama: { enabled: false }, compaction: { reinject: true } });
    const re = run(["hook", "session-start"], JSON.stringify(start), { ...env, vars: { ...env.vars, XDG_DATA_HOME: data } });
    expect(re.stdout).toContain("facts saved just before compaction");
  });

  it("model lines are kept only if their facts appear in the source", () => {
    const src = "Files: src/a.ts\nPROJ-7 open";
    expect(verifiedLines("Decisions:\n- keep PROJ-7 open\n- ship PROJ-9 now", src)).toEqual(["Decisions:", "- keep PROJ-7 open"]);
  });

  it("bloat note names the biggest tool", () => {
    expect(bloatReason({ total: 1000, parts: [{ tool: "mcp__slack__search", results: 3, bytes: 410 }, { tool: "Read", results: 9, bytes: 50 }] })).toBe(
      " Largest: 3 mcp__slack__search results ≈ 41%."
    );
  });
});

describe("explain", () => {
  it("dry-runs a saved result and changes nothing", () => {
    const env = tmpEnv({ ollama: { enabled: false }, compress: { tools: { "mcp__slack__*": { itemMaxChars: 200 } } } });
    const file = path.join(env.home, "r.json");
    fs.writeFileSync(file, JSON.stringify({ tool_name: "mcp__slack__slack_search_messages", tool_response: [{ type: "text", text: slackLike() }] }));
    const r = run(["explain", file], "", env);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("1 rules, lossless");
    expect(r.stdout).toMatch(/2 caps \(your config\)\s+\S+KB\s+\d+%\s+20 texts shortened/);
    expect(r.stdout).toContain("The hook would replace this result");
    expect(fs.existsSync(path.join(env.data, "frugal", "metrics.jsonl"))).toBe(false);
  });
});
