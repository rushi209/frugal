import { describe, expect, it } from "vitest";
import { byteLen, compressText, fitJson, pruneText } from "../src/compress.js";
import { fixture } from "./helpers.js";

const opts = { maxBytes: 12288, maxArrayItems: 20, denyKeys: [] as string[] };

describe("compress pipeline", () => {
  it.each(["jira-search.json", "datadog-logs.json", "slack-history.json"])("%s shrinks by at least 50%%", (f) => {
    const raw = fixture(f);
    const out = compressText(raw, opts);
    expect(byteLen(out)).toBeLessThanOrEqual(opts.maxBytes);
    expect(byteLen(out) / byteLen(raw)).toBeLessThan(0.5);
  });

  it("drops nulls, empties, deny keys, and *_url with html_url sibling", () => {
    const raw = JSON.stringify({
      a: null, b: "", c: [], d: {}, keep: 1, self: "x", avatarUrls: {}, expand: "y", node_id: "z", _links: {},
      html_url: "h", comments_url: "c", other_url: "o"
    });
    expect(JSON.parse(pruneText(raw, opts))).toEqual({ keep: 1, html_url: "h" });
  });

  it("truncates long arrays with a marker", () => {
    const raw = JSON.stringify({ items: Array.from({ length: 25 }, (_, i) => ({ i })) });
    const out = JSON.parse(pruneText(raw, opts)) as { items: unknown[] };
    expect(out.items).toHaveLength(21);
    expect(out.items[20]).toBe("…5 more");
  });

  it("applies keepFields", () => {
    const raw = JSON.stringify({ issues: [{ key: "A-1", fields: { summary: "s", status: { name: "Done", id: "3" }, junk: "j" } }] });
    const out = JSON.parse(pruneText(raw, { ...opts, keepFields: ["key", "summary", "name"] }));
    expect(out).toEqual({ issues: [{ key: "A-1", fields: { summary: "s", status: { name: "Done" } } }] });
  });

  it("strips ANSI, trailing spaces and extra blank lines, but never spacing inside a line", () => {
    expect(pruneText("\u001b[31mERR\u001b[0m   a\t\tb  \n\n\n\n\nc  ", opts)).toBe("ERR   a\t\tb\n\n\nc");
  });

  it("keeps code indentation inside JSON strings", () => {
    const code = "def f():\n    if x:\n        return 1\n";
    const raw = JSON.stringify({ items: [{ path: "a.py", snippet: code, extra: null }] });
    expect(JSON.parse(pruneText(raw, opts)).items[0].snippet).toBe(code);
  });

  it("leaves non-JSON alone apart from whitespace", () => {
    expect(pruneText("{not json", opts)).toBe("{not json");
  });

  it("caps on a UTF-8 boundary", () => {
    const out = compressText("é".repeat(5000), { ...opts, maxBytes: 600 });
    expect(byteLen(out)).toBeLessThanOrEqual(600);
    expect(out).not.toContain("�");
    expect(out).toContain("[frugal: truncated]");
  });
});

describe("generic noise rules", () => {
  it("drops all-zero counter blocks, api url next to html_url, surrogate ids next to human ids", () => {
    const raw = JSON.stringify({
      number: 7, id: 123456, title: "t", html_url: "h", url: "api",
      reactions: { total_count: 0, "+1": 0, heart: 0 },
      stats: { passed: 0, failed: 2 },
      user: { login: "ana", id: 9 },
      label: { name: "bug", id: 5 },
      issue: { key: "PAY-1", id: "10001" }
    });
    expect(JSON.parse(pruneText(raw, opts))).toEqual({
      number: 7, title: "t", html_url: "h",
      stats: { passed: 0, failed: 2 },
      user: { login: "ana" },
      label: { name: "bug", id: 5 },
      issue: { key: "PAY-1" }
    });
  });
});

describe("fitJson: structural fit instead of byte cut", () => {
  const records = Array.from({ length: 30 }, (_, i) => ({ number: i, title: `issue ${i}`, body: "x".repeat(3000) }));

  it("shortens long strings first and keeps every record when that is enough", () => {
    const out = JSON.parse(fitJson(records, { ...opts, maxArrayItems: 30, maxBytes: 12000 })) as { number: number; body: string }[];
    expect(out).toHaveLength(30);
    expect(out[0]!.body).toMatch(/…\[\+\d+ chars\]$/);
  });

  it("then keeps as many whole records as fit, with a count marker", () => {
    const s = fitJson(records, { ...opts, maxBytes: 1500 });
    expect(byteLen(s)).toBeLessThanOrEqual(1500);
    const out = JSON.parse(s) as unknown[];
    expect(out.at(-1)).toMatch(/^…\d+ more$/);
    const kept = out.length - 1;
    expect(Number(/\d+/.exec(out.at(-1) as string)![0]) + kept).toBe(30);
  });

  it("always returns valid JSON for the fixtures", () => {
    for (const f of ["jira-search.json", "datadog-logs.json", "slack-history.json"]) {
      expect(() => JSON.parse(compressText(fixture(f), opts))).not.toThrow();
    }
  });
});
