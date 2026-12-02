// Workspaces for the Bash A/B scenarios. Each setup(dir) builds a small, deterministic project in dir.
// Deterministic on purpose: no timings or dates in output, so identical states print identical text.
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";

const w = (dir, rel, text, mode) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  if (mode) fs.chmodSync(p, mode);
};

function gitInit(dir) {
  const g = (...a) => execFileSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "-c", "init.defaultBranch=main", ...a], { cwd: dir, stdio: "ignore" });
  g("init", "-q");
  g("add", "-A");
  g("commit", "-q", "-m", "initial");
}

// ---------------------------------------------------------------- bugfix
// Correct reference implementations (used to compute the expected values written into the tests).
const ref = {
  formatCents: (c) => {
    const sign = c < 0 ? "-" : "";
    const a = Math.abs(c);
    return `${sign}$${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
  },
  isWeekend: (s) => {
    const d = new Date(`${s}T00:00:00Z`).getUTCDay();
    return d === 6 || d === 0;
  },
  cartTotal: (items, pct) => Math.round(items.reduce((a, i) => a + i.price * i.qty, 0) * (1 - pct / 100)),
  slugify: (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
};

export function setupBugfix(dir) {
  w(dir, "package.json", JSON.stringify({ name: "shop-utils", version: "1.0.0", private: true, type: "module", scripts: { test: "node test/run.js" } }, null, 2) + "\n");
  w(dir, "README.md", "# shop-utils\n\nSmall helpers for the shop frontend. Run the tests with `npm test` (or `node test/run.js`).\n");
  w(
    dir,
    "src/money.js",
    `// Format an integer number of cents as dollars, e.g. -1905 -> "-$19.05".
export function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return sign + "$" + Math.floor(abs / 100) + "." + String(abs % 100);
}
`
  );
  w(
    dir,
    "src/dates.js",
    `// True if an ISO date (YYYY-MM-DD) falls on Saturday or Sunday (UTC).
export function isWeekend(iso) {
  const day = new Date(iso + "T00:00:00Z").getUTCDay();
  return day === 6 || day === 7;
}
`
  );
  w(
    dir,
    "src/cart.js",
    `// Cart total in cents after a percentage discount, rounded to the nearest cent.
export function cartTotal(items, discountPct = 0) {
  const sum = items.reduce((acc, item) => acc + item.price * item.qty, 0);
  return Math.round(sum * (discountPct / 100));
}
`
  );
  w(
    dir,
    "src/slug.js",
    `// URL slug: lowercase, runs of non-alphanumerics become one dash, no leading/trailing dash.
export function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
`
  );
  // table-driven cases with literal expectations
  const cases = [];
  for (const c of [0, 1, 5, 9, 10, 99, 100, 101, 105, 199, 1000, 1005, 1905, 2500, 9999, 10001, 123456, -1, -5, -99, -100, -105, -1905, -10001, 7, 42, 307, 4003, 50050, 99901])
    cases.push(["money", `formatCents(${c})`, `formatCents(${c})`, JSON.stringify(ref.formatCents(c))]);
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < 56; i++) {
    const iso = new Date(start + i * 86400000).toISOString().slice(0, 10);
    cases.push(["dates", `isWeekend("${iso}")`, `isWeekend(${JSON.stringify(iso)})`, JSON.stringify(ref.isWeekend(iso))]);
  }
  const carts = [
    [[{ price: 1999, qty: 1 }], 0],
    [[{ price: 1999, qty: 2 }], 10],
    [[{ price: 500, qty: 3 }, { price: 250, qty: 4 }], 0],
    [[{ price: 500, qty: 3 }, { price: 250, qty: 4 }], 25],
    [[{ price: 1234, qty: 1 }], 15],
    [[{ price: 999, qty: 10 }], 5],
    [[{ price: 1, qty: 1 }], 50],
    [[], 20],
    [[{ price: 4500, qty: 2 }, { price: 1250, qty: 1 }], 12],
    [[{ price: 333, qty: 3 }], 33]
  ];
  for (const [items, pct] of carts)
    for (const p of [pct, 0, 100].filter((v, i, a) => a.indexOf(v) === i))
      cases.push(["cart", `cartTotal(${JSON.stringify(items)}, ${p})`, `cartTotal(${JSON.stringify(items)}, ${p})`, JSON.stringify(ref.cartTotal(items, p))]);
  for (const s of ["Hello World", "  Leading and trailing  ", "Already-slugged", "Ünïcödé Stuff", "C++ & Rust!", "2026 Holiday Sale", "a--b__c", "UPPER case", "Trailing dash -", "---", "Mixed 123 numbers 456", "dots.in.name", "slash/and\\backslash", "emoji 🎉 party", "tabs\tand\nnewlines"])
    cases.push(["slug", `slugify(${JSON.stringify(s)})`, `slugify(${JSON.stringify(s)})`, JSON.stringify(ref.slugify(s))]);

  const body = cases.map(([mod, name, expr, exp]) => `  [${JSON.stringify(mod)}, ${JSON.stringify(name)}, () => ${expr}, ${exp}],`).join("\n");
  w(
    dir,
    "test/run.js",
    `// Deterministic test runner (no timings) for shop-utils. Do not edit expectations.
import { formatCents } from "../src/money.js";
import { isWeekend } from "../src/dates.js";
import { cartTotal } from "../src/cart.js";
import { slugify } from "../src/slug.js";

const cases = [
${body}
];

let pass = 0;
let fail = 0;
const byModule = {};
console.log("TAP version 13");
console.log("1.." + cases.length);
cases.forEach(([mod, name, fn, expected], i) => {
  let actual;
  try { actual = fn(); } catch (e) { actual = "threw " + e.message; }
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  byModule[mod] ??= { pass: 0, fail: 0 };
  if (ok) { pass++; byModule[mod].pass++; console.log("ok " + (i + 1) + " - " + mod + ": " + name); }
  else {
    fail++; byModule[mod].fail++;
    console.log("not ok " + (i + 1) + " - " + mod + ": " + name);
    console.log("  ---");
    console.log("  expected: " + JSON.stringify(expected));
    console.log("  actual:   " + JSON.stringify(actual));
    console.log("  ...");
  }
});
for (const [m, r] of Object.entries(byModule)) console.log("# " + m + ": " + r.pass + " passed, " + r.fail + " failed");
console.log("# tests " + cases.length);
console.log("# pass  " + pass);
console.log("# fail  " + fail);
process.exitCode = fail ? 1 : 0;
`
  );
  gitInit(dir);
  return { total: cases.length, testsHash: fs.readFileSync(path.join(dir, "test/run.js"), "utf8") };
}

// ---------------------------------------------------------------- ci-log
export function setupCi(dir) {
  w(dir, "package.json", JSON.stringify({ name: "billing-service", version: "3.2.0", private: true, type: "module" }, null, 2) + "\n");
  w(
    dir,
    "config/app.json",
    JSON.stringify({ service: "billing", region: "eu-west-1", port: 8080, timeoutMs: "30s", retries: 8, logLevel: "info", features: { invoicesV2: true, legacyExport: false } }, null, 2) + "\n"
  );
  w(dir, "config/README.md", "Config schema: port (int), timeoutMs (integer milliseconds), retries (integer, 0-5), region (eu-west-1 | us-east-1), logLevel (debug|info|warn|error).\n");
  const mods = Array.from({ length: 240 }, (_, i) => `billing/${["core", "api", "ledger", "tax", "export", "notify"][i % 6]}/module_${String(i).padStart(3, "0")}`);
  w(
    dir,
    "ci.js",
    `// CI pipeline for billing-service: build -> validate-config -> package -> smoke. Deterministic output.
import * as fs from "node:fs";
const mods = ${JSON.stringify(mods)};
const log = (s) => console.log(s);
log("==> step 1/4: build");
mods.forEach((m, i) => {
  log("[" + String(Math.floor(((i + 1) / mods.length) * 100)).padStart(3) + "%] Compiling " + m + ".ts -> dist/" + m + ".js");
  if (i % 37 === 11) log("warning: " + m + ".ts: 'Buffer()' is deprecated, use Buffer.from() (TS6385)");
});
log("build: 240 modules compiled, 7 warnings");
log("==> step 2/4: validate-config");
const cfg = JSON.parse(fs.readFileSync("config/app.json", "utf8"));
const errors = [];
if (!Number.isInteger(cfg.port)) errors.push("port must be an integer");
if (!Number.isInteger(cfg.timeoutMs)) errors.push("timeoutMs must be an integer number of milliseconds (got " + JSON.stringify(cfg.timeoutMs) + ")");
else if (!Number.isInteger(cfg.retries) || cfg.retries < 0 || cfg.retries > 5) errors.push("retries must be an integer from 0 to 5 (got " + JSON.stringify(cfg.retries) + ")");
if (!["eu-west-1", "us-east-1"].includes(cfg.region)) errors.push("region must be eu-west-1 or us-east-1");
for (let i = 0; i < 60; i++) log("  check " + String(i + 1).padStart(2) + "/60: schema rule config." + ["port", "timeoutMs", "retries", "region", "logLevel", "features"][i % 6] + " evaluated");
if (errors.length) log("  ERROR config/app.json: " + errors[0]);
log("==> step 3/4: package");
for (let i = 0; i < 60; i++) log("  packaging asset " + String(i + 1).padStart(3) + "/60: dist/assets/chunk-" + (i * 2654435761 % 4294967296).toString(16).padStart(8, "0") + ".js");
log("==> step 4/4: smoke");
if (errors.length) {
  log("  smoke: skipped (an earlier step failed)");
  log("CI FAILED: 1 step failed (validate-config)");
  process.exitCode = 1;
} else {
  log("  smoke: GET /healthz -> 200");
  log("CI PASSED");
}
`
  );
  w(dir, "ci.sh", "#!/bin/sh\nexec node ci.js\n", 0o755);
  gitInit(dir);
  return {};
}

// ---------------------------------------------------------------- poll
export function setupPoll(dir) {
  w(dir, "package.json", JSON.stringify({ name: "ops", private: true, type: "module" }) + "\n");
  const pods = Array.from({ length: 24 }, (_, i) => `checkout-7f9c${String(i).padStart(2, "0")}`);
  w(
    dir,
    "deploy-status",
    `#!/usr/bin/env node
// Rollout status for service "checkout". Completes about 50 seconds after the first check.
// Usage: ./deploy-status [--wait SECONDS]   (--wait sleeps before checking)
import * as fs from "node:fs";
const i = process.argv.indexOf("--wait");
if (i > 0) { const s = Math.min(Number(process.argv[i + 1]) || 0, 30); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000); }
const stamp = ".deploy-start";
if (!fs.existsSync(stamp)) fs.writeFileSync(stamp, String(Date.now()));
const done = Date.now() - Number(fs.readFileSync(stamp, "utf8")) > 50000;
const pods = ${JSON.stringify(pods)};
const out = [];
out.push("Service:  checkout");
out.push("Strategy: RollingUpdate (maxSurge 25%, maxUnavailable 0)");
if (!done) {
  out.push("Status:   IN PROGRESS - waiting for rollout to finish: 12 of 24 updated replicas are available");
  out.push("Target:   checkout:2.7.3 (from 2.7.2)");
  out.push("");
  out.push("POD                 VERSION  STATUS             READY  NODE");
  pods.forEach((p, k) => out.push(p.padEnd(20) + (k < 12 ? "2.7.3" : "2.7.2").padEnd(9) + (k < 12 ? "Running" : k < 18 ? "ContainerCreating" : "Running").padEnd(19) + (k < 12 || k >= 18 ? "1/1" : "0/1").padEnd(7) + "node-" + (k % 6)));
  out.push("");
  out.push("Events:");
  for (let k = 0; k < 12; k++) out.push("  Normal  ScalingReplicaSet  Scaled up replica set checkout-7f9c to " + (k + 13) + "; scaled down checkout-6d1a to " + (11 - k));
} else {
  out.push("Status:   COMPLETE - deployment \\"checkout\\" successfully rolled out");
  out.push("Version:  checkout:2.7.3");
  out.push("");
  out.push("POD                 VERSION  STATUS             READY  NODE");
  pods.forEach((p, k) => out.push(p.padEnd(20) + "2.7.3".padEnd(9) + (k === 5 || k === 17 ? "CrashLoopBackOff" : k === 9 ? "Pending" : "Running").padEnd(19) + (k === 5 || k === 17 || k === 9 ? "0/1" : "1/1").padEnd(7) + "node-" + (k % 6)));
}
console.log(out.join("\\n"));
`,
    0o755
  );
  return { version: "2.7.3", runningPods: 21 };
}
