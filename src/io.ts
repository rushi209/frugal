// stdin helpers and the fail-open runner (S5).

export async function readStdin(maxBytes = 64 * 1024 * 1024): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const b = chunk as Buffer;
    total += b.length;
    if (total > maxBytes) throw new Error("stdin too large");
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Test hook for fail-open tests: FRUGAL_TEST_THROW=<point> makes that point throw. */
export function faultPoint(name: string): void {
  if (process.env.FRUGAL_TEST_THROW === name) throw new Error(`injected fault: ${name}`);
}

/**
 * Run a hook/status-line body so that it can never disturb Claude Code:
 * any error, or running past the deadline, exits 0 with no output.
 */
export async function failOpen(deadlineMs: number, body: () => Promise<string | undefined>): Promise<never> {
  const timer = setTimeout(() => process.exit(0), deadlineMs);
  timer.unref();
  let out: string | undefined;
  try {
    out = await body();
  } catch (e) {
    if (process.env.FRUGAL_DEBUG) process.stderr.write(`frugal: ${(e as Error).stack ?? e}\n`);
    out = undefined;
  }
  clearTimeout(timer);
  if (out) {
    await new Promise<void>((resolve) => process.stdout.write(out, () => resolve()));
  }
  process.exit(0);
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}
