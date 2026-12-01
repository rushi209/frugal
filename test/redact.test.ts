import { describe, expect, it } from "vitest";
import { redact } from "../src/redact.js";

const SAMPLES: [string, string][] = [
  ["aws key", "key AKIAIOSFODNN7EXAMPLE here"],
  ["aws secret", "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"],
  ["github", "token ghp_abcdefghijklmnopqrstuvwxyz0123456789 ok"],
  ["github pat", "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz"],
  ["gitlab", "glpat-abcdefghij1234567890"],
  ["slack bot", "xoxb-1234567890-0987654321-AbCdEfGhIjKlMnOp"],
  ["slack app", "xapp-1-A0123-4567-abcdef0123"],
  ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
  ["bearer", "Authorization: Bearer abc.def-ghi_jkl123456"],
  ["password", "db password=hunter22secret and more"],
  ["password json", '{"password": "s3cr3t-value"}'],
  ["api key", "API_KEY: sk_live_abcdef123456"],
  ["google", "AIzaSyA1234567890abcdefghijklmnopqrstuv"]
];

const SECRET_PARTS = [
  "AKIAIOSFODNN7EXAMPLE",
  "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
  "github_pat_11ABCDEFG",
  "glpat-abcdefghij1234567890",
  "xoxb-1234567890",
  "xapp-1-A0123",
  "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
  "abc.def-ghi_jkl123456",
  "hunter22secret",
  "s3cr3t-value",
  "sk_live_abcdef123456",
  "AIzaSyA1234567890"
];

describe("redact (S2)", () => {
  it.each(SAMPLES)("redacts %s", (_name, s) => {
    const out = redact(s);
    expect(out).toContain("[REDACTED");
    for (const p of SECRET_PARTS) expect(out).not.toContain(p);
  });

  it("redacts private key blocks", () => {
    const s = "x\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nAAAA\n-----END RSA PRIVATE KEY-----\ny";
    expect(redact(s)).toBe("x\n[REDACTED:private-key]\ny");
  });

  it("leaves ordinary text alone", () => {
    const s = "PAY-123: checkout fails after 3 retries, see https://example.com/x?id=42";
    expect(redact(s)).toBe(s);
  });
});
