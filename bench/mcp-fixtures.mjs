// Deterministic MCP payloads shaped like the ones from a real-world test on a work laptop:
//  - chat search: one big markdown string inside JSON (Slack-MCP style), 40 hits with
//    channel/user ids, timestamps, permalinks, prose and "context before/after" blocks
//  - issue search: dense JSON (Jira style), 50 issues, few empty fields
// Each fixture hides answers in late records and in prose, so lossy rules that drop them show up.
const NAMES = ["Priya Raman", "Chen Li", "Marco Rossi", "Aisha Bello", "Tom Becker", "Yuki Sato", "Lena Novak", "Omar Haddad"];
const CHANNELS = [
  ["#inc-checkout", "C07ABCDE12"],
  ["#payments-eng", "C03PAYENG9"],
  ["#release-train", "C05RELTRN1"],
  ["#support-escalations", "C02SUPESC7"]
];
const FILLER = [
  "Looking at the dashboards again, the error rate climbed slowly over the afternoon rather than all at once, which makes me think it is load related rather than a bad config push.",
  "I talked to the on-call from the gateway team and they are seeing the same thing on their side, so it is probably not only us, but they could not say when it started.",
  "Can we please keep the discussion in the incident channel so that the timeline stays in one place, it is getting hard to follow across threads.",
  "The customer-facing status page has been updated with a short note, and support has a macro ready in case tickets start coming in over the weekend.",
  "I would rather not rush another change out before we understand what happened, the last time we did that we ended up with two problems instead of one.",
  "For what it is worth the synthetic checks in the other regions look fine, so whatever this is seems limited to the European traffic for now."
];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

export function chatSearch() {
  const r = rng(7);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const hits = [];
  for (let i = 0; i < 40; i++) {
    const [ch, chId] = i % 3 === 0 ? CHANNELS[0] : pick(CHANNELS);
    const who = pick(NAMES);
    const ts = 1764338580 + i * 913;
    let msg = [pick(FILLER), pick(FILLER)].join("\n\n");
    if (i === 31) msg = `${pick(FILLER)}\n\nAfter the call we agreed to keep the new card redirect switched off until the gateway team confirms their fix, and to tell support that refunds go through the old flow in the meantime.`;
    if (i === 22) msg = `${pick(FILLER)}\n\nRollback is done, we are now on build 4.11.7 everywhere and the error rate is back to normal.`;
    if (i === 35) msg = `${pick(FILLER)}\n\nI opened PAY-219 for the missing retry metric so we can alert on it next time.`;
    hits.push(
      [
        `## Result ${i + 1}`,
        `**Channel:** ${ch} (${chId})`,
        `**From:** ${who} (U0${(4000 + i * 37).toString(36).toUpperCase()})`,
        `**Time:** 2026-11-${28 + Math.floor(i / 20)} ts ${ts}.00${4200 + i}`,
        `**Permalink:** https://acme.slack.com/archives/${chId}/p${ts}00${4200 + i}`,
        "**Message:**",
        msg,
        "**Context before:**",
        `> ${pick(NAMES)}: ${pick(FILLER)}`,
        `> ${pick(NAMES)}: ${pick(FILLER)}`,
        "**Context after:**",
        `> ${pick(NAMES)}: ${pick(FILLER)}`
      ].join("\n")
    );
  }
  const text = `# Search results for "checkout incident" (40 matches)\n\n${hits.join("\n\n")}`;
  const truth = {
    incCheckoutCount: hits.filter((h) => h.includes("(C07ABCDE12)")).length,
    rollbackBuild: "4.11.7",
    rollbackPermalink: /Permalink:\*\* (\S+)/.exec(hits[22])[1],
    pay219Author: /From:\*\* ([^(]+) \(/.exec(hits[35])[1].trim(),
    decisionKeyword: "redirect" // the decision: keep the new card redirect off
  };
  return { payload: { ok: true, query: "checkout incident", messages: text }, truth };
}

export function issueSearch() {
  const r = rng(11);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const statuses = ["Open", "In Progress", "In Review", "Done"];
  const prios = ["Highest", "High", "Medium", "Low"];
  const issues = [];
  for (let i = 0; i < 50; i++) {
    const key = `PAY-${1200 + i}`;
    let description = `${pick(FILLER)} ${pick(FILLER)}`;
    if (i === 41) description = `${pick(FILLER)} The fix is to send an idempotency key with every capture call so that retries cannot charge twice.`;
    issues.push({
      key,
      fields: {
        summary: `${pick(["Checkout", "Refunds", "Ledger", "Payouts"])}: ${pick(["timeout on capture", "duplicate webhook", "slow report", "missing metric", "retry storm", "wrong currency rounding"])} (${i})`,
        status: { name: statuses[i % 4] },
        priority: { name: pick(prios) },
        assignee: { displayName: pick(NAMES), accountId: `5b10ac8d82e05b22cc7d${(1000 + i).toString(16)}` },
        reporter: { displayName: pick(NAMES), accountId: `5b10ac8d82e05b22cc7e${(2000 + i).toString(16)}` },
        created: `2026-10-${String(1 + (i % 28)).padStart(2, "0")}T09:${String(i % 60).padStart(2, "0")}:00.000+0000`,
        updated: `2026-11-${String(1 + (i % 28)).padStart(2, "0")}T16:${String(i % 60).padStart(2, "0")}:00.000+0000`,
        labels: i % 7 === 0 ? ["incident"] : [],
        components: [{ name: pick(["api", "worker", "web"]) }],
        description
      }
    });
  }
  const truth = {
    total: issues.length,
    highestOpen: issues.filter((x) => x.fields.priority.name === "Highest" && x.fields.status.name === "Open").map((x) => x.key).sort(),
    idempotencyKey: issues[41].key,
    assigneeOf1234: issues[34].fields.assignee.displayName
  };
  return { payload: { total: issues.length, maxResults: 50, startAt: 0, issues }, truth };
}
