import { describe, expect, it } from "vitest";
import { byteLen, compressText, pruneText } from "../src/compress.js";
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

  it("strips ANSI and collapses whitespace in non-JSON text", () => {
    expect(pruneText("\u001b[31mERR\u001b[0m   a\t\tb\n\n\n\nc  ", opts)).toBe("ERR a b\n\nc");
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
