// Generates deterministic, realistic MCP payload fixtures (synthetic data, no real orgs).
import { writeFileSync } from "node:fs";

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const base = "https://example.atlassian.net";

const user = (n) => ({
  self: `${base}/rest/api/3/user?accountId=5b10ac8d82e05b22cc7d4${n}`,
  accountId: `5b10ac8d82e05b22cc7d4${n}`,
  emailAddress: null,
  avatarUrls: Object.fromEntries(["48x48", "24x24", "16x16", "32x32"].map((s) => [s, `https://avatar.example.com/${n}/${s}.png`])),
  displayName: pick(["Ana Ruiz", "Ben Okafor", "Chen Li", "Dana Weiss"]),
  active: true,
  timeZone: "UTC",
  accountType: "atlassian"
});

const issues = Array.from({ length: 30 }, (_, i) => ({
  expand: "operations,versionedRepresentations,editmeta,changelog,renderedFields",
  id: String(10000 + i),
  self: `${base}/rest/api/3/issue/${10000 + i}`,
  key: `PAY-${100 + i}`,
  fields: {
    summary: pick(["Checkout fails on retry", "Timeout calling ledger service", "Refund webhook duplicated", "Card BIN lookup slow"]),
    status: { self: `${base}/rest/api/3/status/3`, description: "", iconUrl: `${base}/images/icons/statuses/inprogress.png`, name: pick(["In Progress", "To Do", "Done"]), id: "3", statusCategory: { self: `${base}/rest/api/3/statuscategory/4`, id: 4, key: "indeterminate", colorName: "yellow", name: "In Progress" } },
    priority: { self: `${base}/rest/api/3/priority/2`, iconUrl: `${base}/images/icons/priorities/high.svg`, name: pick(["High", "Medium", "Low"]), id: "2" },
    assignee: user(i % 4),
    reporter: user((i + 1) % 4),
    labels: i % 3 ? ["payments", "backend"] : [],
    components: [],
    fixVersions: [],
    customfield_10010: null,
    customfield_10020: null,
    customfield_10021: null,
    customfield_10030: "",
    environment: null,
    duedate: null,
    created: `2026-11-${String(1 + (i % 28)).padStart(2, "0")}T10:00:00.000+0000`,
    updated: `2026-11-${String(1 + (i % 28)).padStart(2, "0")}T12:30:00.000+0000`,
    issuetype: { self: `${base}/rest/api/3/issuetype/10001`, id: "10001", description: "A problem.", iconUrl: `${base}/images/icons/issuetypes/bug.svg`, name: "Bug", subtask: false, avatarId: 10303, hierarchyLevel: 0 },
    project: { self: `${base}/rest/api/3/project/10000`, id: "10000", key: "PAY", name: "Payments", projectTypeKey: "software", simplified: false, avatarUrls: { "48x48": `${base}/a/48.png`, "24x24": `${base}/a/24.png`, "16x16": `${base}/a/16.png`, "32x32": `${base}/a/32.png` } },
    watches: { self: `${base}/rest/api/3/issue/PAY-${100 + i}/watchers`, watchCount: 2, isWatching: false },
    votes: { self: `${base}/rest/api/3/issue/PAY-${100 + i}/votes`, votes: 0, hasVoted: false }
  }
}));
writeFileSync("test/fixtures/jira-search.json", JSON.stringify({ expand: "names,schema", startAt: 0, maxResults: 50, total: 30, issues }, null, 2));

const logs = Array.from({ length: 60 }, (_, i) => ({
  id: `AQAAAZK${i}xYz${i * 7}`,
  type: "log",
  attributes: {
    timestamp: `2026-12-01T10:${String(i % 60).padStart(2, "0")}:00.000Z`,
    status: pick(["error", "warn", "info"]),
    service: "checkout-api",
    host: `ip-10-0-${i % 5}-${i % 7}.ec2.internal`,
    message: `\u001b[31mERROR\u001b[0m   ledger call failed    after 3 retries: upstream timeout (request_id=req-${i})`,
    tags: ["env:prod", "service:checkout-api", "version:2.4.1", "kube_namespace:payments", "pod_name:checkout-api-7d9f-xk2", "region:us-east-1"],
    attributes: { http: { method: "POST", status_code: 504, url_details: { path: "/v1/charge", host: "checkout.internal" } }, duration: 30012345678, trace_id: null, span_id: "", usr: {}, error: { kind: "TimeoutError", stack: null } }
  }
}));
writeFileSync("test/fixtures/datadog-logs.json", JSON.stringify({ data: logs, links: { next: "https://api.datadoghq.com/api/v2/logs/events?page[cursor]=abc" }, meta: { page: { after: "abc" }, elapsed: 132, request_id: "pddv1Ch", status: "done" } }, null, 2));

const msgs = Array.from({ length: 40 }, (_, i) => ({
  type: "message",
  user: `U0${1000 + (i % 6)}`,
  text: pick(["deploy of checkout-api 2.4.1 is rolling", "seeing 504s on /v1/charge again", "rolled back, error rate back to normal", "can someone look at PAY-112?"]),
  ts: `17330${i}.0001${i}`,
  client_msg_id: `c0ffee${i}-aaaa-bbbb-cccc-dddd${i}`,
  team: "T0001",
  blocks: [{ type: "rich_text", block_id: `b${i}`, elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "same text again for the rich block" }] }] }],
  reactions: i % 4 ? [] : [{ name: "eyes", users: ["U01001"], count: 1 }],
  edited: null,
  thread_ts: null,
  reply_count: 0,
  is_locked: false,
  attachments: []
}));
writeFileSync("test/fixtures/slack-history.json", JSON.stringify({ ok: true, messages: msgs, has_more: true, pin_count: 0, channel_actions_ts: null, channel_actions_count: 0, response_metadata: { next_cursor: "bmV4dF90czoxNzMz" } }, null, 2));
console.log("fixtures written");

// ---- Confluence (storage-format HTML bodies), synthetic ----
const cbase = "https://example.atlassian.net/wiki";
const status = (c, t) => `<ac:structured-macro ac:name="status" ac:schema-version="1" ac:macro-id="${Math.floor(rnd() * 1e9)}"><ac:parameter ac:name="colour">${c}</ac:parameter><ac:parameter ac:name="title">${t}</ac:parameter></ac:structured-macro>`;
const cuser = (id) => `<ac:link><ri:user ri:account-id="5b10ac8d82e05b22cc7d4${id}" ri:local-id="${Math.floor(rnd() * 1e9)}" /></ac:link>`;
const para = (t) => `<p style="margin-left: 0.0px;"><span style="color: rgb(23,43,77);">${t}</span></p>`;
const filler = (n) => Array.from({ length: n }, (_, i) => para(`Step ${i + 1}: verify the dashboard panel <strong>checkout-api / ${pick(["p95 latency", "error rate", "ledger timeouts", "queue depth"])}</strong> and record the value in the incident channel. See <a href="${cbase}/spaces/PAY/pages/${2000 + i}">related runbook ${i + 1}</a>.`)).join("");
function runbook(i) {
  const svc = ["checkout-api", "ledger-service", "refund-worker", "card-bin-lookup", "payout-scheduler"][i];
  const html =
    `<ac:layout><ac:layout-section ac:type="two_equal"><ac:layout-cell>` +
    `<h1>${svc} runbook</h1>${para(`Owner: ${cuser(i)} ${status("Green", "PRODUCTION")}`)}` +
    `<ac:structured-macro ac:name="info" ac:schema-version="1" ac:macro-id="m${i}"><ac:rich-text-body>${para(`This runbook covers incidents for <code>${svc}</code>. Max client retries: <strong>${3 + i}</strong>.`)}</ac:rich-text-body></ac:structured-macro>` +
    `<h2>Rollback</h2>` +
    `<ac:structured-macro ac:name="code" ac:schema-version="1" ac:macro-id="c${i}"><ac:parameter ac:name="language">bash</ac:parameter><ac:parameter ac:name="theme">Midnight</ac:parameter><ac:plain-text-body><![CDATA[kubectl -n payments rollout undo deploy/${svc} --to-revision=${40 + i}]]></ac:plain-text-body></ac:structured-macro>` +
    `<h2>Escalation</h2><table data-layout="default" ac:local-id="t${i}"><colgroup><col style="width: 226.0px;" /><col style="width: 226.0px;" /></colgroup><tbody>` +
    `<tr><th><p><strong>Level</strong></p></th><th><p><strong>Contact</strong></p></th></tr>` +
    `<tr><td><p>L1</p></td><td><p>#pay-oncall (ext. ${4100 + i})</p></td></tr>` +
    `<tr><td><p>L2</p></td><td><p>${cuser((i + 1) % 4)} (ext. ${4200 + i})</p></td></tr></tbody></table>` +
    `<h2>Checks</h2>${filler(12)}` +
    `</ac:layout-cell></ac:layout-section></ac:layout>`;
  return {
    id: String(3000 + i),
    type: "page",
    status: "current",
    title: `${svc} runbook`,
    spaceId: "98304",
    parentId: "2900",
    parentType: "page",
    position: i,
    authorId: `5b10ac8d82e05b22cc7d4${i}`,
    ownerId: `5b10ac8d82e05b22cc7d4${i}`,
    lastOwnerId: null,
    createdAt: "2026-06-01T10:00:00.000Z",
    version: { createdAt: "2026-11-20T10:00:00.000Z", message: "", number: 17 + i, minorEdit: false, authorId: `5b10ac8d82e05b22cc7d4${i}` },
    body: { storage: { representation: "storage", value: html } },
    _links: { editui: `/pages/resumedraft.action?draftId=${3000 + i}`, webui: `/spaces/PAY/pages/${3000 + i}`, edituiv2: `/spaces/PAY/pages/edit-v2/${3000 + i}`, tinyui: `/x/${i}AbC` }
  };
}
writeFileSync("test/fixtures/confluence-pages.json", JSON.stringify({ results: Array.from({ length: 5 }, (_, i) => runbook(i)), _links: { next: null, base: cbase } }, null, 2));
console.log("confluence fixture written");
