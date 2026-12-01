// S1/S8 static check: no non-loopback http(s) URLs in shipped source.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ALLOWED = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?=[:/]|$)/;
const bad = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".ts")) {
      const lines = readFileSync(p, "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
          if (!ALLOWED.test(m[0])) bad.push(`${p}:${i + 1}: ${m[0]}`);
        }
      });
    }
  }
}
walk("src");
if (bad.length) {
  console.error("Non-loopback URLs found in src/ (S1):\n" + bad.join("\n"));
  process.exit(1);
}
console.log("check-urls: ok (no non-loopback URLs in src/)");
