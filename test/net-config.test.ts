import { describe, expect, it } from "vitest";
import { isLoopbackUrl, loopbackFetch } from "../src/net.js";
import { ConfigError, normalizeModel, priceFor, validateConfig, DEFAULTS } from "../src/config.js";

describe("loopback guard (S1)", () => {
  it.each(["http://127.0.0.1:11434", "http://localhost:11434/api", "http://[::1]:11434", "http://127.1.2.3"])("allows %s", (u) => {
    expect(isLoopbackUrl(u)).toBe(true);
  });
  it.each([
    "http://10.0.0.1:11434",
    "https://api.example.com",
    "http://localhost.evil.com",
    "http://127.0.0.1.nip.io",
    "http://user:pw@127.0.0.1",
    "file:///etc/passwd",
    "http://0.0.0.0:11434",
    "not a url"
  ])("refuses %s", (u) => {
    expect(isLoopbackUrl(u)).toBe(false);
  });
  it("loopbackFetch refuses before any I/O", async () => {
    await expect(loopbackFetch("https://example.com", { timeoutMs: 100 })).rejects.toThrow(/loopback/);
  });
});

describe("config", () => {
  it("rejects unknown keys", () => {
    expect(() => validateConfig({ monthlyCap: 1, telemetry: true })).toThrow(ConfigError);
    expect(() => validateConfig({ compress: { nope: 1 } })).toThrow(/unknown key/);
  });
  it("refuses non-loopback ollama url", () => {
    expect(() => validateConfig({ ollama: { url: "http://192.168.1.5:11434" } })).toThrow(/loopback/);
  });
  it("merges partial config over defaults", () => {
    const c = validateConfig({ monthlyCap: 250, prices: { "claude-opus": { inputPerMTok: 5 } } });
    expect(c.monthlyCap).toBe(250);
    expect(c.compress.maxBytes).toBe(DEFAULTS.compress.maxBytes);
    expect(c.prices["claude-opus"]).toEqual({ inputPerMTok: 5, outputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0 });
  });
  it("normalises Vertex / Bedrock model ids", () => {
    expect(normalizeModel("claude-sonnet-4-5@20250929")).toBe("claude-sonnet-4-5");
    expect(normalizeModel("us.anthropic.claude-opus-4-1-20250805-v1:0")).toBe("claude-opus-4-1");
    expect(normalizeModel("claude-opus-5-5[1m]")).toBe("claude-opus-5-5");
    expect(normalizeModel("projects/p/locations/us-east5/publishers/anthropic/models/claude-haiku-4-5@20251001")).toBe("claude-haiku-4-5");
  });
  it("picks the longest matching price prefix", () => {
    const c = validateConfig({ prices: { "claude-opus": { inputPerMTok: 5 }, "claude-opus-5": { inputPerMTok: 7 } } });
    expect(priceFor(c, "claude-opus-5-5@2026").inputPerMTok).toBe(7);
    expect(priceFor(c, "claude-opus-4-1").inputPerMTok).toBe(5);
    expect(priceFor(c, "claude-haiku-5-5").inputPerMTok).toBe(0);
  });
});
