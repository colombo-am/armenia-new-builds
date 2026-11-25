/**
 * Hand-checked corrections to a project's data, applied while the dataset is built.
 *
 * scraper/project_fixes.json holds, per project id, what a check against a live source found wrong:
 *
 *     {"fixes": {"<project id>": {
 *         "remove": true,                                   // not a project a buyer can find (or a duplicate)
 *         "set": {"developer": "…", "completion": "2027-05-31", "social": {"instagram": "…"}},
 *         "unset": ["phones", "floors"],                    // a value that came from the wrong page
 *         "remove_images": ["<url>"], "remove_phones": ["<number>"],
 *         "add_sources": [{"name": "site.am", "url": "…"}], "remove_sources": ["<url>"],
 *         "unverified": {"reference": "<url>"},             // kept on the map, marked unconfirmed: only a mention remains
 *         "why": "…", "evidence": "…", "checked": "YYYY-MM-DD"}}}
 *
 * Prices are corrected through scraper/price_verified_*.json instead, which already carries the
 * evidence and the unverifiable case. Every fix says why and what page showed it.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { truthy } from "./textutil.ts";

export const FIXES_FILE = join(dirname(fileURLToPath(import.meta.url)), "project_fixes.json");

export type Project = Record<string, any>;
export type Fix = Record<string, any>;
export type Fixes = Record<string, Fix>;

export function load(): Fixes {
  return existsSync(FIXES_FILE) ? (JSON.parse(readFileSync(FIXES_FILE, "utf8")).fixes ?? {}) : {};
}

const isDict = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const orList = (v: unknown): any[] => (truthy(v) ? (v as any[]) : []);

/** Last 8 digits of a phone number, which is how two spellings of one number are matched. */
function digits(phone: string | null | undefined): string {
  return (phone || "").replace(/[^0-9]/g, "").slice(-8);
}

/** The project's first remaining source link, for when its main link is gone. */
export function firstSource(p: Project): string | null {
  return orList(p["sources"]).find((s) => truthy(s["url"]))?.["url"] ?? null;
}

/** Apply one project's corrections in place. */
export function fixProject(p: Project, fix: Fix): void {
  for (const [key, value] of Object.entries(truthy(fix["set"]) ? fix["set"] : {})) {
    p[key] = isDict(value) && isDict(p[key]) ? { ...(truthy(p[key]) ? p[key] : {}), ...value } : value;
  }
  for (const key of orList(fix["unset"])) p[key] = Array.isArray(p[key]) ? [] : null;
  if (truthy(fix["remove_images"])) {
    const gone = new Set<string>(fix["remove_images"]);
    p["images"] = orList(p["images"]).filter((u) => !gone.has(u));
  }
  if (truthy(fix["remove_phones"])) {
    const gone = new Set<string>(fix["remove_phones"].map(digits));
    p["phones"] = orList(p["phones"]).filter((x) => !gone.has(digits(x)));
  }
  if (truthy(fix["remove_sources"])) {
    const gone = new Set<string>(fix["remove_sources"]);
    p["sources"] = orList(p["sources"]).filter((s) => !gone.has(s["url"]));
    if (gone.has(p["source_url"])) p["source_url"] = firstSource(p);
  }
  const known = new Set(orList(p["sources"]).map((s) => s["url"] ?? null));
  p["sources"] = [...orList(p["sources"]), ...orList(fix["add_sources"]).filter((s) => !known.has(s["url"] ?? null))];
  if (truthy(fix["unverified"])) p["unverified"] = fix["unverified"];
  const dataFix: Record<string, unknown> = {};
  for (const k of ["why", "checked"]) if (truthy(fix[k])) dataFix[k] = fix[k];
  p["data_fix"] = dataFix;
}

/** Drop the projects a fix removes and correct the rest; returns the kept list. */
export function apply(projects: Project[], { fixes = null }: { fixes?: Fixes | null } = {}): Project[] {
  const all = fixes ?? load();
  const kept: Project[] = [];
  for (const p of projects) {
    const id = [p["id"], ...orList(p["merged_ids"])].find((i) => Object.hasOwn(all, i));
    const fix = id === undefined ? undefined : all[id];
    if (truthy(fix) && truthy(fix!["remove"])) continue;
    if (truthy(fix)) fixProject(p, fix!);
    kept.push(p);
  }
  return kept;
}
