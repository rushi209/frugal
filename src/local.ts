// `frugal setup-local`: get the local models ready and measure them on this machine.
// Talks only to the local Ollama daemon (loopback). Pulling a model makes the daemon download it;
// that only happens with --yes.
import * as os from "node:os";
import type { Config } from "./config.js";
import { loopbackFetch } from "./net.js";
import { chat, embed, ollamaAvailable } from "./ollama.js";
import { verifySummary } from "./route.js";

const SAMPLE =
  "PROJ-4821 Checkout fails for EU cards. Opened 2026-11-30 by the payments team. Customers using cards issued in the EU see a generic error at the last step of checkout. The logs show HTTP 502 from the card gateway in 18% of attempts since release 4.12.0, starting right after the deploy. The team suspects the new 3-D Secure redirect, which was rolled out to all EU traffic at once instead of gradually. A rollback was discussed but rejected because it also removes the fraud-rule fix that went out in the same release. Next step agreed: put the redirect behind a feature flag and roll it out to 5% of traffic. Details: http://localhost:8080/browse/PROJ-4821";

async function timed<T>(f: () => Promise<T>): Promise<{ v: T; ms: number }> {
  const t = Date.now();
  const v = await f();
  return { v, ms: Date.now() - t };
}

async function pull(cfg: Config, model: string): Promise<boolean> {
  try {
    const r = await loopbackFetch(`${cfg.ollama.url.replace(/\/+$/, "")}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, stream: false }),
      timeoutMs: 60 * 60_000
    });
    return r.ok;
  } catch {
    return false;
  }
}

export async function setupLocal(cfg: Config, yes: boolean, log: (...s: string[]) => void): Promise<number> {
  if (!cfg.ollama.enabled) {
    log("ollama.enabled is false in your frugal config: local models are off. Set it to true to use them.");
    return 1;
  }
  const memGB = os.totalmem() / 1024 ** 3;
  const chatOk = memGB >= 12;
  log(`Memory: ${memGB.toFixed(0)} GB. ${chatOk ? "Enough for embeddings and a ~4B chat model." : "Under 12 GB: embeddings only is recommended (leave route at \"rank\")."}`);

  const t = await ollamaAvailable(cfg, 1500);
  if (!t.ok) {
    log(`Ollama is not reachable at ${cfg.ollama.url}. Install it from the Ollama website, start it (\`ollama serve\`), then run this again.`);
    return 1;
  }
  const have = (m: string) => t.models.some((x) => x === m || x === `${m}:latest`);
  // Already have a small local chat model? Use it instead of downloading the default.
  const local = t.models.filter((m) => !t.remote.includes(m));
  const altChat = !have(cfg.ollama.chatModel) ? local.find((m) => /qwen|llama|gemma|phi|mistral/i.test(m) && /(^|[:-])(\d+(\.\d+)?)b\b/i.test(m) && Number(/(\d+(?:\.\d+)?)b\b/i.exec(m)![1]) <= 14) : undefined;
  if (altChat) {
    log(`Using ${altChat}, which you already have, for summaries (set ollama.chatModel to "${altChat}" to keep it).`);
    cfg = { ...cfg, ollama: { ...cfg.ollama, chatModel: altChat } };
  }
  const want = [cfg.ollama.embedModel, ...(chatOk ? [cfg.ollama.chatModel] : [])];
  const missing = want.filter((m) => !have(m));
  if (missing.length) {
    if (!yes) {
      log(`Missing models: ${missing.join(", ")}. Run \`frugal setup-local --yes\` to have Ollama download them (several GB), or \`ollama pull <model>\` yourself.`);
      return 1;
    }
    for (const m of missing) {
      log(`Pulling ${m} through your local Ollama (this can take a while)…`);
      if (!(await pull(cfg, m))) {
        log(`Could not pull ${m}. Try \`ollama pull ${m}\`.`);
        return 1;
      }
    }
  }

  log("", "Self-test (timings on this machine):");
  const e1 = await timed(() => embed(cfg, ["warm up"], 60_000));
  const e2 = await timed(() => embed(cfg, Array.from({ length: 20 }, (_, i) => `${SAMPLE} ${i}`), 30_000));
  if (!e1.v || !e2.v) {
    log(`- embeddings (${cfg.ollama.embedModel}): FAILED`);
    return 1;
  }
  log(`- embeddings: first call ${(e1.ms / 1000).toFixed(1)}s (loads the model), 20 items ${(e2.ms / 1000).toFixed(1)}s`);
  let summaryMs: number | undefined;
  if (chatOk) {
    await timed(() => chat(cfg, "Reply with OK.", "ping", 120_000));
    const s = await timed(() =>
      chat(cfg, "Write 3 short bullets. Copy every identifier, number, date and URL exactly. No preamble.", SAMPLE, 60_000)
    );
    if (!s.v) log(`- summary (${cfg.ollama.chatModel}): FAILED`);
    else {
      summaryMs = s.ms;
      log(`- summary: ${(s.ms / 1000).toFixed(1)}s per long item; fact check ${verifySummary(SAMPLE, s.v) ? "passed" : "failed (frugal would keep the original)"}`);
    }
  }
  const route = summaryMs !== undefined && summaryMs < 6000 ? "both" : "rank";
  log(
    "",
    "Ready. The measured win is per-item caps on chat search (no local model needed):",
    JSON.stringify({ ...(altChat ? { ollama: { chatModel: altChat } } : {}), compress: { tools: { "mcp__slack__*": { itemMaxChars: 400 } } } }, null, 2),
    `Experimental: add "route": "${route}" to a tool where you usually ask about a few items, then watch its fetch-back rate in \`frugal report\`.`,
    route === "rank" ? "(Summaries look slow here, so ranking only is suggested.)" : "",
    "Try a rule on a saved result first: frugal explain result.json --local --query \"what you asked\""
  );
  return 0;
}
