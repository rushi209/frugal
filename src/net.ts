// S1: the only network path in frugal. Loopback only.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLoopbackUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return true;
  // 127.0.0.0/8
  return /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(host) && host.split(".").every((o) => Number(o) <= 255);
}

export class NonLoopbackError extends Error {}

export function assertLoopback(raw: string): void {
  if (!isLoopbackUrl(raw)) throw new NonLoopbackError(`frugal only talks to loopback addresses, refused: ${raw}`);
}

/** fetch() that refuses anything but loopback and never follows redirects off-host. */
export async function loopbackFetch(url: string, init: RequestInit & { timeoutMs: number }): Promise<Response> {
  assertLoopback(url);
  const { timeoutMs, ...rest } = init;
  return fetch(url, { ...rest, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
}

/**
 * Ollama "cloud" models (e.g. gpt-oss:120b-cloud, glm-4.6:cloud) are served from ollama.com:
 * the local daemon forwards the prompt off-machine. Loopback URL or not, that breaks S1.
 */
export function isRemoteOllamaModel(name: string): boolean {
  return /(?:^|[-:_./])cloud(?:$|[-_.:])/i.test(name.trim());
}
