// S2: secret redaction before anything is cached, logged or sent to Ollama.

type Rule = { name: string; re: RegExp; replace?: (m: string, ...g: string[]) => string };

const RULES: Rule[] = [
  { name: "private-key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: "aws-access-key", re: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  {
    name: "aws-secret",
    re: /(aws_secret_access_key|aws_session_token)(["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{20,}/gi,
    replace: (_m, k, sep) => `${k}${sep}[REDACTED:aws-secret]`
  },
  { name: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g },
  { name: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { name: "gitlab-token", re: /\bgl(?:pat|dt|rt|ptt|cbt|oas)-[A-Za-z0-9_-]{20,}\b/g },
  { name: "slack-token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
  { name: "slack-app-token", re: /\bxapp-\d-[A-Za-z0-9-]{10,}\b/g },
  { name: "slack-webhook", re: /hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g },
  { name: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g },
  {
    name: "bearer",
    re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g,
    replace: (_m, kind) => `${kind} [REDACTED:auth]`
  },
  {
    name: "password",
    re: /\b(password|passwd|pwd|secret|client_secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token)(["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;&"'}]+)/gi,
    replace: (_m, k, sep, v: string) => {
      const q = v.startsWith('"') ? '"' : v.startsWith("'") ? "'" : "";
      return `${k}${sep}${q}[REDACTED:secret]${q}`;
    }
  }
];

export function redact(text: string): string {
  let out = text;
  for (const r of RULES) {
    out = r.replace
      ? out.replace(r.re, r.replace as (substring: string, ...args: string[]) => string)
      : out.replace(r.re, `[REDACTED:${r.name}]`);
  }
  return out;
}

export function redactionCount(before: string, after: string): number {
  if (before === after) return 0;
  return (after.match(/\[REDACTED:/g) ?? []).length - (before.match(/\[REDACTED:/g) ?? []).length;
}
