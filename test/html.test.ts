import { describe, expect, it } from "vitest";
import { htmlToText, looksLikeHtml } from "../src/html.js";
import { compressText } from "../src/compress.js";
import { fixture } from "./helpers.js";

describe("HTML → text", () => {
  it("keeps text, links, code, mentions, status and table rows", () => {
    const html =
      '<h2>Rollback</h2><p style="x">Run <a href="https://wiki/x">the guide</a> &amp; then:</p>' +
      '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[kubectl rollout undo deploy/a && echo "<ok>"]]></ac:plain-text-body></ac:structured-macro>' +
      '<p>Owner <ac:link><ri:user ri:account-id="abc123" /></ac:link></p>' +
      '<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Red</ac:parameter><ac:parameter ac:name="title">DEPRECATED</ac:parameter></ac:structured-macro>' +
      "<table><tr><th><p>Level</p></th><th><p>Contact</p></th></tr><tr><td><p>L1</p></td><td><p>ext. 4100</p></td></tr></table>" +
      "<script>alert(1)</script><style>.a{}</style><ul><li>one</li><li>two</li></ul>";
    const t = htmlToText(html);
    expect(t).toContain("## Rollback");
    expect(t).toContain("Run the guide (https://wiki/x) & then:");
    expect(t).toContain('kubectl rollout undo deploy/a && echo "<ok>"');
    expect(t).toContain("@user:abc123");
    expect(t).toContain("[status: DEPRECATED]");
    expect(t).toContain("| Level | Contact |");
    expect(t).toContain("| L1 | ext. 4100 |");
    expect(t).toContain("- one\n- two");
    expect(t).not.toMatch(/alert|\.a\{|<\/?(p|ac:|ri:|table|tr|td|th|ul|li|h2|a |script|style)\b/);
  });

  it("only triggers on markup-heavy strings", () => {
    expect(looksLikeHtml("a < b and c > d in plain text ".repeat(20))).toBe(false);
    expect(looksLikeHtml("<p>x</p>".repeat(50))).toBe(true);
  });

  it("Confluence fixture: keeps every fact and saves > 40%", () => {
    const raw = JSON.stringify(JSON.parse(fixture("confluence-pages.json")));
    const out = compressText(raw, { maxBytes: 0, maxArrayItems: 0, denyKeys: [] });
    expect(Buffer.byteLength(out) / Buffer.byteLength(raw)).toBeLessThan(0.6);
    for (let i = 0; i < 5; i++) {
      expect(out).toContain(`--to-revision=${40 + i}`);
      expect(out).toContain(`ext. ${4100 + i}`);
      expect(out).toContain(`Max client retries: ${3 + i}`);
    }
  });
});
