/** Ground elevation (metres above sea level) for project coordinates via Open-Meteo (Copernicus DEM), cached. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { request, writeText } from "./fetch.ts";
import { pyCompare, pyDumps, pyRound } from "./pycompat.ts";

/** Cache location; tests point it at a temporary file. */
export const paths = { cache: join(dirname(fileURLToPath(import.meta.url)), ".elevation_cache.json") };
export const ENDPOINT = "https://api.open-meteo.com/v1/elevation";
export const BATCH = 100;
/** Seconds to wait after a failed attempt (times the attempt number) and after each batch; tests set both to 0. */
export const DELAYS = { retry: 10, batch: 3 };

const fixed = (x: number, digits: number): string => pyRound(x, digits).toFixed(digits);

export function _key(lat: number, lng: number): string {
  return `${fixed(lat, 4)},${fixed(lng, 4)}`;
}

/** `json.dumps(cache)` as Python wrote it: every elevation is a float, so whole numbers keep their ".0". */
export function dumpCache(cache: Map<string, number>): string {
  const num = (v: number): string => (Number.isInteger(v) && Math.abs(v) < 1e16 ? `${v}.0` : pyDumps(v));
  return `{${[...cache].map(([k, v]) => `${pyDumps(k)}: ${num(v)}`).join(", ")}}`;
}

async function fetchBatch(chunk: string[]): Promise<unknown[] | null> {
  const lats = chunk.map((k) => k.split(",")[0]).join(",");
  const lngs = chunk.map((k) => k.split(",")[1]).join(",");
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const body = JSON.parse(await request(`${ENDPOINT}?latitude=${lats}&longitude=${lngs}`, { timeout: 30 }));
      return body.elevation || [];
    } catch (e) { // 429 rate limit or network: back off, then give up for this run
      console.error(`elevation lookup failed (${e instanceof Error ? e.message : e}), retrying`);
      await sleep(DELAYS.retry * (attempt + 1) * 1000);
    }
  }
  return null;
}

/** Set p.elevation_m for every project; network failures leave the field unset. */
export async function addElevations(projects: { lat: number; lng: number; elevation_m?: number }[]): Promise<void> {
  const cache = new Map<string, number>(existsSync(paths.cache) ? Object.entries(JSON.parse(readFileSync(paths.cache, "utf8"))) : []);
  const missing = [...new Set(projects.map((p) => _key(p.lat, p.lng)))].filter((k) => !cache.has(k)).sort(pyCompare);
  let changed = false;
  for (let i = 0; i < missing.length; i += BATCH) {
    const chunk = missing.slice(i, i + BATCH);
    const values = await fetchBatch(chunk);
    if (values === null) break;
    chunk.forEach((k, j) => {
      const v = values[j];
      if (typeof v === "number") {
        cache.set(k, v);
        changed = true;
      }
    });
    await sleep(DELAYS.batch * 1000);
  }
  if (changed || !existsSync(paths.cache)) writeText(paths.cache, dumpCache(cache));
  for (const p of projects) {
    const v = cache.get(_key(p.lat, p.lng));
    if (v !== undefined) p.elevation_m = pyRound(v);
  }
}
