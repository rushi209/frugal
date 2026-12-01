// Deterministic HTML → text for markup-heavy tool output (e.g. Confluence storage format,
// Jira rendered fields, raw web pages). Keeps all visible text, link targets and code;
// drops tags, attributes, styles and scripts. No parsing library, no execution.

// Private-use placeholder protects "<" inside CDATA from tag stripping.
const LT = "\uE000";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™"
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const TAG = /<\/?[a-z][a-z0-9:-]*(?:\s[^<>]*)?\/?>/gi;

/** Heuristic: is this string mostly HTML markup? */
export function looksLikeHtml(s: string): boolean {
  if (s.length < 200) return false;
  const tags = s.match(TAG);
  if (!tags || tags.length < 5) return false;
  const markup = tags.reduce((a, t) => a + t.length, 0);
  return markup / s.length > 0.15;
}

export function htmlToText(html: string): string {
  let s = html;
  // CDATA (Confluence code macros) keeps its content verbatim.
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, body: string) => "\n```\n" + body.replace(/</g, LT) + "\n```\n");
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  // Confluence: user mentions and status lozenges carry meaning; keep them as text.
  s = s.replace(/<ri:user\b[^>]*?ri:(?:account-id|userkey|username)\s*=\s*["']([^"']+)["'][^>]*\/?>/gi, " @user:$1 ");
  s = s.replace(
    /<ac:structured-macro\b[^>]*ac:name=["']status["'][^>]*>[\s\S]*?<ac:parameter ac:name=["']title["']>([\s\S]*?)<\/ac:parameter>[\s\S]*?<\/ac:structured-macro>/gi,
    " [status: $1] "
  );
  // Tables: one line per row, cells joined with " | ".
  s = s.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_m, row: string) => {
    const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) =>
      c[1]!.replace(/<(br|\/p|\/div|\/li)\b[^>]*>/gi, " ").replace(TAG, "").replace(/\s+/g, " ").trim()
    );
    return `\n| ${cells.join(" | ")} |\n`;
  });
  s = s.replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, "");
  // Links: keep text and target.
  s = s.replace(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, text: string) => {
    const t = text.replace(TAG, "").trim();
    return t && t !== href ? `${t} (${href})` : href;
  });
  s = s.replace(/<img\b[^>]*?alt\s*=\s*["']([^"']+)["'][^>]*>/gi, "[image: $1]");
  s = s.replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => "\n" + "#".repeat(Number(n)) + " ");
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<(br|hr)\b[^>]*\/?>/gi, "\n");
  s = s.replace(/<\/?(p|div|tr|table|ul|ol|section|article|blockquote|pre|h[1-6]|ac:[a-z-]+|ri:[a-z-]+)\b[^>]*>/gi, "\n");
  s = s.replace(TAG, "");
  s = decodeEntities(s).replaceAll(LT, "<");
  return s
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
