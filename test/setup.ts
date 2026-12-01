// Offline guard (S1 / §10): any non-loopback fetch in the test process throws.
import { isLoopbackUrl } from "../src/net.js";

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!isLoopbackUrl(url)) throw new Error(`offline test guard: blocked non-loopback fetch to ${url}`);
  return realFetch(input, init);
}) as typeof fetch;
