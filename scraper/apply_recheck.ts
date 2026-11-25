/**
 * Split full re-check results (scraper/recheck_<date>_<i>.json) into price/geo/stage verification files the build applies.
 *
 * Usage: node scraper/apply_recheck.ts 20260915
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pyDumps } from "./pycompat.ts";
import { writeText } from "./fetch.ts";
import { truthy } from "./textutil.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

const isDict = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Files `recheck_<stamp>_*.json` in `dir`, sorted by name (code point order). */
function recheckFiles(dir: string, stamp: string): string[] {
  const prefix = `recheck_${stamp}_`;
  return readdirSync(dir).filter((n) => n.startsWith(prefix) && n.endsWith(".json")).sort();
}

export function main(stamp: string, dir: string = HERE): number {
  const files = recheckFiles(dir, stamp);
  if (!files.length) {
    console.error(`no recheck_${stamp}_*.json files`);
    return 1;
  }
  const prices: Record<string, any>[] = [];
  const geos: Record<string, any>[] = [];
  const stages: Record<string, any>[] = [];
  for (const f of files) {
    let rows: unknown;
    try {
      rows = JSON.parse(readFileSync(join(dir, f), "utf8"));
    } catch (e) {
      console.error(`skip ${f}: ${(e as Error).message}`);
      continue;
    }
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!isDict(r) || !truthy(r["id"])) continue;
      const base = { id: r["id"], title: r["title"] ?? null };
      if (isDict(r["price"]) && truthy(r["price"]["verdict"])) prices.push({ ...base, ...r["price"] });
      const loc: Record<string, any> = isDict(r["location"]) ? r["location"] : {};
      // an "unlocatable" verdict without coordinates would drop the project from the map; keep the current pin instead
      if (truthy(loc["verdict"]) && !(loc["verdict"] === "unlocatable" && (loc["lat"] ?? null) === null)) geos.push({ ...base, ...loc });
      const n: Record<string, any> = isDict(r["numbers"]) ? r["numbers"] : {};
      if (truthy(n["floors"]) || truthy(n["completion"]) || truthy(n["stage"])) {
        stages.push({ ...base, stage: n["stage"] ?? null, floors: n["floors"] ?? null, completion: n["completion"] ?? null,
          evidence_url: n["evidence_url"] ?? null, notes: n["notes"] ?? null });
      }
    }
  }
  for (const [name, rows] of [["price", prices], ["geo", geos], ["stage", stages]] as const) {
    writeText(join(dir, `${name}_verified_${stamp}_full.json`), pyDumps(rows, { ensureAscii: false, indent: 1 }));
    console.error(`${name}: ${rows.length} records`);
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv[2] ?? "");
