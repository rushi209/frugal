// `frugal pause` / `frugal resume`: turn frugal's hooks into no-ops without editing any settings.
// The flag lives in frugal's own data dir.
import * as fs from "node:fs";
import { dataPath, readPrivateJson, writePrivateFile } from "./paths.js";

type Flag = { v: 1; until: number }; // until = 0: paused until resumed

function flagFile(): string {
  return dataPath("paused.json");
}

export function pausedUntil(now = Date.now()): number | undefined {
  let f: Flag | undefined;
  try {
    f = readPrivateJson<Flag>(flagFile());
  } catch {
    return undefined;
  }
  if (!f || f.v !== 1 || typeof f.until !== "number") return undefined;
  if (f.until !== 0 && f.until <= now) return undefined;
  return f.until;
}

export function isPaused(now = Date.now()): boolean {
  return pausedUntil(now) !== undefined;
}

export function pause(minutes: number | undefined, now = Date.now()): string {
  const until = minutes && minutes > 0 ? now + minutes * 60_000 : 0;
  writePrivateFile(flagFile(), JSON.stringify({ v: 1, until } satisfies Flag));
  return until ? `frugal paused until ${new Date(until).toLocaleTimeString()}. Tool output is passed through unchanged.` : "frugal paused. Tool output is passed through unchanged. Run `frugal resume` to turn it back on.";
}

export function resume(): string {
  fs.rmSync(flagFile(), { force: true });
  return "frugal resumed.";
}
