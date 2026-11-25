/** Location consensus across sources and reverse-geocode street checks. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INTERVALS, request, writeText } from "./fetch.ts";
import { B, DISTRICT_PATTERNS, PROVINCE_NAMES, PY_SPACE, TOWN_PATTERNS, pyStrip } from "./geo_admin.ts";
import { NOMINATIM_HOST, UA, nominatimTurn, urlencode } from "./geocode.ts";
import { pyDumps, pyRound } from "./pycompat.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Cache locations; tests point them at temporary files (then call `_reset()`). */
export const paths = { reverse: join(HERE, ".reverse_cache.json"), street: join(HERE, ".street_cache.json") };
export const CLUSTER_M = 150;
export const DISAGREE_M = 300;
export const GEO_WEIGHT: Record<string, number> = {
  "myhome.am": 3, "redgroup.am": 2.5, "redinvest.am": 2.5, "karucapatoxic.am": 2, "construction.am": 1.5,
  "ar-go.am": 1.5, "dignisi.am": 1, "ac-box.com": 1, "yerevan.etagi.com": 1, "novostroiki-yerevan.com": 0.5, "geoln.com": 0.5,
};
export const DEVELOPER_SITE_WEIGHT = 3;

INTERVALS[NOMINATIM_HOST] = Math.max(INTERVALS[NOMINATIM_HOST] ?? 0, 1.1);

export interface Point { lat: number; lng: number }
export interface Observation extends Point { source: string; [k: string]: unknown }
export interface Consensus { lat: number; lng: number; spread_m: number; support: string[]; outliers: string[] }
export interface Reverse { road: string | null; suburb: string | null; city: string | null; display: string | null }
export type Translit = (text: string) => string;
type Line = [number, number][];

const fixed = (x: number, digits: number): string => pyRound(x, digits).toFixed(digits);
const RAD = Math.PI / 180;

export function _haversine(a: Point, b: Point): number {
  const [la1, lo1, la2, lo2] = [a.lat * RAD, a.lng * RAD, b.lat * RAD, b.lng * RAD];
  const [sa, so] = [Math.sin((la2 - la1) / 2), Math.sin((lo2 - lo1) / 2)];
  const h = sa * sa + Math.cos(la1) * Math.cos(la2) * (so * so);
  return 12742000 * Math.asin(Math.sqrt(h));
}

/** Python 3.12's `sum()` of floats: Neumaier-compensated, so results match digit for digit. */
export function pySum(values: number[]): number {
  let sum = 0;
  let c = 0;
  for (const x of values) {
    const t = sum + x;
    c += Math.abs(sum) >= Math.abs(x) ? sum - t + x : x - t + sum;
    sum = t;
  }
  return c && Number.isFinite(c) ? sum + c : sum;
}

/**
 * Pick the best-supported coordinate among per-source observations.
 *
 * Identical coordinates copied between aggregators count once. Returns
 * {lat, lng, spread_m, support, outliers} or null when there are no observations.
 */
export function locationConsensus(obs: Observation[]): Consensus | null {
  const uniq = new Map<string, Observation & { w: number }>();
  for (const o of obs) {
    if (!(38.8 <= o.lat && o.lat <= 41.4 && 43.3 <= o.lng && o.lng <= 46.7)) continue;
    const key = `${pyRound(o.lat, 5)},${pyRound(o.lng, 5)}`;
    const w = Object.hasOwn(GEO_WEIGHT, o.source) ? GEO_WEIGHT[o.source]! : DEVELOPER_SITE_WEIGHT;
    const old = uniq.get(key);
    if (old === undefined || w > old.w) uniq.set(key, { ...o, w });
  }
  const pts = [...uniq.values()];
  if (!pts.length) return null;
  let best: typeof pts = [];
  let bestW = 0.0;
  for (const c of pts) {
    const group = pts.filter((q) => _haversine(c, q) <= CLUSTER_M);
    const w = pySum(group.map((q) => q.w));
    if (w > bestW) [best, bestW] = [group, w];
  }
  const totalW = pySum(best.map((q) => q.w));
  const lat = pySum(best.map((q) => q.lat * q.w)) / totalW;
  const lng = pySum(best.map((q) => q.lng * q.w)) / totalW;
  let spread = 0;
  for (const a of pts) for (const b of pts) spread = Math.max(spread, _haversine(a, b));
  return { lat, lng, spread_m: pyRound(spread), support: best.map((q) => q.source), outliers: pts.filter((q) => !best.includes(q)).map((q) => q.source) };
}

let _cache: Map<string, Reverse> | null = null;

export function _load(): Map<string, Reverse> {
  return (_cache ??= new Map(existsSync(paths.reverse) ? Object.entries(JSON.parse(readFileSync(paths.reverse, "utf8"))) : []));
}

/** Forget both in-memory caches so the next calls re-read the files (tests). */
export function _reset(): void {
  _cache = null;
  _streetCache = null;
}

/** Nominatim reverse geocode (cached, 1 req/s): {road, suburb, city, display}; null when the request fails. */
export async function reverse(lat: number, lng: number): Promise<Reverse | null> {
  const key = `${fixed(lat, 5)},${fixed(lng, 5)}`;
  const cache = _load();
  if (cache.has(key)) return cache.get(key)!;
  const q = urlencode({ lat: pyDumps(lat), lon: pyDumps(lng), format: "jsonv2", zoom: "17", addressdetails: "1" });
  let d: { address?: Record<string, string>; display_name?: string };
  try {
    d = JSON.parse(await nominatimTurn(() => request(`https://nominatim.openstreetmap.org/reverse?${q}`, { headers: { "User-Agent": UA, "Accept-Language": "en" }, timeout: 20 })));
  } catch {
    return null;
  }
  const a = d.address || {};
  const out: Reverse = {
    road: (a["road"] || a["pedestrian"] || a["residential"]) ?? null, suburb: (a["suburb"] || a["quarter"]) ?? null,
    city: (a["city"] || a["town"] || a["village"]) ?? null, display: d.display_name ?? null,
  };
  cache.set(key, out);
  writeText(paths.reverse, pyDumps(cache, { ensureAscii: false }));
  return out;
}

export const STREET_STOP = "street|str|st|avenue|ave|pogh|poghots|lane|nrbants|district|block|thaghamas|village|city|yerevan|armenia|kotayk|the|of|and|residential|complex|building";
const STREET_STOP_RE = new RegExp(`^(?:${STREET_STOP})$`, "u");
const DIGIT_WORD = /\p{Nd}+[\p{L}\p{N}_/.-]*/gu;

/** Distinctive lower-case word stems of an address, after transliteration; `translit` maps any script to Latin. */
export function streetTokens(text: string, translit: Translit): Set<string> {
  const t = translit(text || "").replace(DIGIT_WORD, " ");
  const norm = (w: string): string => [...w.replaceAll("kh", "k").replaceAll("gh", "g").replaceAll("y", "i").replaceAll("ts", "c").replaceAll("q", "k")].slice(0, 6).join("");
  return new Set((t.match(/[a-z]{4,}/g) ?? []).filter((w) => !STREET_STOP_RE.test(w)).map(norm));
}

/** True/False when the address names a street we can compare with the pin's reverse-geocoded road; null if unknown. */
export function streetMatches(address: string | null | undefined, rev: Partial<Reverse> | null | undefined, translit: Translit): boolean | null {
  if (!rev || !Object.keys(rev).length || !address) return null;
  const addr = streetTokens(address, translit);
  const road = streetTokens([rev.road, rev.suburb].filter(Boolean).join(" "), translit);
  if (!addr.size || !road.size) return null;
  return [...addr].some((w) => road.has(w));
}

let _streetCache: Map<string, Line[]> | null = null;

const PLACES_RE = new RegExp(`^(?:(${[...Object.values(DISTRICT_PATTERNS), ...Object.values(TOWN_PATTERNS), ...Object.values(PROVINCE_NAMES)].join("|")}))$`, "iu");
const STREET_KEYWORD = new RegExp(`street|${B}st${B}\\.?|avenue|ave${B}|lane|փ\\.|փողոց|պող|ул\\.|улица|пр\\.`, "iu");
const NOT_NAME_WORDS = new RegExp(`${B}(h\\.|house|building|bldg|block|lot|plot|apt\\.?|no\\.?|street|st\\.?|ave\\.?|avenue|lane|th|rd|nd)${B}|ք\\.|փ\\.|գ\\.|փողոց|թաղամաս|համայնք|մարզ`, "giu");
const HOUSE_NUMBER = new RegExp(`${B}\\p{Nd}+[\\p{L}\\p{N}_/.\\-]*${B}|\\p{Nd}+`, "gu");
const INITIAL = /(?<![\p{L}\p{N}_])[A-ZԱ-Ֆ]\.\s*/gu;
const SPACES = new RegExp(`${PY_SPACE}+`, "gu");
const AREA_WORDS = /region|community|village|complex|residential|district/iu;

/** Street part of an address: prefer the chunk carrying a house number or a street keyword. */
export function _streetName(address: string | null | undefined): string | null {
  const a = (address || "").replace(/\([^)]*\)/gu, " ").replace(/^\s*between\s+/iu, "");
  const parts = a.split(/[,;]/u).map(pyStrip).filter(Boolean);
  let best: [number, number, string] | null = null;
  for (const [idx, part] of parts.entries()) {
    const score = (/\p{Nd}/u.test(part) ? 2 : 0) + (STREET_KEYWORD.test(part) ? 1 : 0);
    let name = part.replace(HOUSE_NUMBER, " ").replace(NOT_NAME_WORDS, " ").replace(INITIAL, " ");
    name = name.replace(SPACES, " ").replace(/^[ .-]+|[ .-]+$/gu, "");
    const letters = name.replace(/[^A-Za-zԱ-ևЀ-ӿ]/gu, "");
    if (letters.length < 4 || PLACES_RE.test(pyStrip(name)) || AREA_WORDS.test(name)) continue;
    if (best === null || score > best[0]) best = [score, -idx, name];
  }
  return best === null ? null : best[2];
}

function _loadStreets(): Map<string, Line[]> {
  return (_streetCache ??= new Map(existsSync(paths.street) ? Object.entries(JSON.parse(readFileSync(paths.street, "utf8"))) : []));
}

interface GeoJson { type?: string; coordinates?: any }

/** Nominatim geometry (lat, lng polylines) for `query`, cached; [] when nothing matched or the request failed. */
export async function _nominatimLines(query: string): Promise<Line[]> {
  const cache = _loadStreets();
  if (cache.has(query)) return cache.get(query)!;
  const q = urlencode({ q: query, format: "jsonv2", countrycodes: "am", limit: "5", polygon_geojson: "1", polygon_threshold: "5e-05" });
  let rows: { geojson?: GeoJson }[];
  try {
    rows = JSON.parse(await nominatimTurn(() => request(`https://nominatim.openstreetmap.org/search?${q}`, { headers: { "User-Agent": UA, "Accept-Language": "en" }, timeout: 25 })));
  } catch {
    return [];
  }
  const lines: Line[] = [];
  for (const row of rows) {
    const g = row.geojson ?? {};
    const coords = g.coordinates;
    if (g.type === "LineString") lines.push(coords.map((c: number[]): [number, number] => [c[1]!, c[0]!]));
    else if (g.type === "MultiLineString") lines.push(...coords.map((ln: number[][]) => ln.map((c): [number, number] => [c[1]!, c[0]!])));
    else if (g.type === "Point") lines.push([[coords[1], coords[0]]]);
  }
  cache.set(query, lines);
  writeText(paths.street, pyDumps(cache));
  return lines;
}

/** Metres from the pin to the nearest vertex/segment of the street named in the address (null if street not found). */
export async function distanceToStreet(lat: number, lng: number, address: string | null | undefined, city: string | null | undefined): Promise<[number | null, string | null]> {
  const name = _streetName(address);
  if (!name) return [null, null];
  const lines = await _nominatimLines([name, city, "Armenia"].filter(Boolean).join(", "));
  if (!lines.length) return [null, name];
  const pin = { lat, lng };
  let best: number | null = null;
  for (const ln of lines) {
    ln.forEach(([la, lo], i) => {
      let d = _haversine(pin, { lat: la, lng: lo });
      if (i) {
        const [pla, plo] = ln[i - 1]!;
        for (const t of [0.25, 0.5, 0.75]) d = Math.min(d, _haversine(pin, { lat: pla + (la - pla) * t, lng: plo + (lo - plo) * t }));
      }
      best = best === null ? d : Math.min(best, d);
    });
  }
  return [best, name];
}
