/** Address geocoding for Armenia via OpenStreetMap Nominatim (cached, rate-limited to 1 req/s). */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INTERVALS, request, writeText } from "./fetch.ts";
import { PY_SPACE, pyStrip } from "./geo_admin.ts";
import { pyDumps, quotePlus } from "./pycompat.ts";

/** Cache location; tests point it at a temporary file (then call `_reset()`). */
export const paths = { cache: join(dirname(fileURLToPath(import.meta.url)), ".geocode_cache.json") };
export const ENDPOINT = "https://nominatim.openstreetmap.org/search";
export const UA = "armenia-new-builds-map/1.0 (research prototype)";
export const NOMINATIM_HOST = "nominatim.openstreetmap.org";
/** south, west, north, east */
export const ARMENIA_BBOX = [38.8, 43.4, 41.35, 46.7] as const;
export const AREA_TYPES = new Set(["city", "town", "village", "hamlet", "suburb", "neighbourhood", "quarter", "city_district", "district", "municipality", "county", "state", "administrative", "locality"]);

INTERVALS[NOMINATIM_HOST] = Math.max(INTERVALS[NOMINATIM_HOST] ?? 0, 1.1);

export interface Hit { lat: number; lng: number; type: string | null; display: string | null }
export interface GeocodeResult { lat: number; lng: number; precision: "address" | "street" | "district" | "city"; query: string; area_fallback: boolean }

let _cache: Map<string, Hit | null> | null = null;
let _turn: Promise<unknown> = Promise.resolve();

/** Run `task` after every earlier call has finished: Nominatim requests from this process go one at a time. */
export function nominatimTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = _turn.then(task, task);
  _turn = run.catch(() => undefined);
  return run;
}

export function _load(): Map<string, Hit | null> {
  return (_cache ??= new Map(existsSync(paths.cache) ? Object.entries(JSON.parse(readFileSync(paths.cache, "utf8"))) : []));
}

function _save(): void {
  writeText(paths.cache, pyDumps(_load(), { ensureAscii: false, indent: 0 }));
}

/** Forget the in-memory cache so the next call re-reads the file (tests). */
export function _reset(): void {
  _cache = null;
}

/** `urllib.parse.urlencode(params)`: `quote_plus` on keys and values, in insertion order. */
export function urlencode(params: Record<string, string>): string {
  return Object.entries(params).map(([k, v]) => `${quotePlus(k)}=${quotePlus(v)}`).join("&");
}

/** Cached Nominatim hit for `q`; null for no match or a failed request (failures are not cached). */
export async function _query(q: string): Promise<Hit | null> {
  const cache = _load();
  if (cache.has(q)) return cache.get(q)!;
  const url = `${ENDPOINT}?${urlencode({ q, format: "jsonv2", countrycodes: "am", limit: "1", addressdetails: "0" })}`;
  let rows: Record<string, string>[];
  try {
    rows = JSON.parse(await nominatimTurn(() => request(url, { headers: { "User-Agent": UA, "Accept-Language": "en" }, timeout: 20 })));
  } catch {
    return null;
  }
  let hit: Hit | null = null;
  const first = rows[0];
  if (first) {
    const lat = Number(first["lat"]);
    const lng = Number(first["lon"]);
    const [s, w, n, e] = ARMENIA_BBOX;
    if (s <= lat && lat <= n && w <= lng && lng <= e) {
      hit = { lat, lng, type: (first["addresstype"] || first["type"]) ?? null, display: first["display_name"] ?? null };
    }
  }
  cache.set(q, hit);
  _save();
  return hit;
}

/** Nominatim display name for a geocode() result (from cache). */
export function geocodeDisplay(hit: { query?: string }): string | null {
  return _load().get(hit.query || "")?.display ?? null;
}

const joinParts = (...parts: (string | null | undefined)[]): string => parts.filter(Boolean).join(", ");
const LEADING_NUMBER = /^\s*\p{Nd}+[\p{L}\p{N}_/\-]*\s+/u;
const TRAILING_NUMBER = /\s*\p{Nd}+[\p{L}\p{N}_/\-]*\s*$/u;

/**
 * Geocode an Armenian address, progressively relaxing the query.
 *
 * @param address street address, e.g. "Aivazovsky 5".
 * @param city city/town, e.g. "Yerevan".
 * @param district optional district/community.
 * @param options.accept optional callable(hit) -> bool (hit has lat, lng, type, display) used to reject wrong matches.
 * @returns {lat, lng, precision: "address"|"street"|"district"|"city", query, area_fallback} or null;
 *   area_fallback is true when an address/street query only matched an area (suburb, village...), reported as "district".
 */
export async function geocode(
  address: string | null | undefined,
  city: string | null | undefined = null,
  district: string | null | undefined = null,
  { accept = null }: { accept?: ((hit: Hit) => boolean) | null } = {},
): Promise<GeocodeResult | null> {
  const cityS = pyStrip(city || "") || null;
  const districtS = pyStrip(district || "") || null;
  const addr = pyStrip((address || "").replace(new RegExp(`${PY_SPACE}+`, "gu"), " ")) || null;
  const attempts: [string, GeocodeResult["precision"]][] = [];
  if (addr && /[԰-֏Ѐ-ӿ]/u.test(addr)) attempts.push([addr, "address"]);
  if (addr) {
    attempts.push([joinParts(addr, cityS || districtS, "Armenia"), "address"]);
    const street = pyStrip(addr.replace(LEADING_NUMBER, "").replace(TRAILING_NUMBER, ""));
    if (street && street !== addr) attempts.push([joinParts(street, cityS || districtS, "Armenia"), "street"]);
  }
  if (addr && addr.includes(",")) {
    const head = pyStrip(addr.split(",")[0]!);
    const headStreet = pyStrip(head.replace(TRAILING_NUMBER, ""));
    for (const q of [head, headStreet]) {
      if (q && [...q].length >= 4) attempts.push([joinParts(q, cityS || districtS, "Armenia"), q === head ? "address" : "street"]);
    }
  }
  if (districtS) attempts.push([[...new Set([districtS, cityS, "Armenia"].filter(Boolean))].join(", "), "district"]);
  if (cityS) attempts.push([`${cityS}, Armenia`, "city"]);
  const seen = new Set<string>();
  for (const [q, basePrecision] of attempts) {
    let precision = basePrecision;
    if (seen.has(q)) continue;
    seen.add(q);
    const hit = await _query(q);
    if (hit && (accept === null || accept(hit))) {
      const fallback = (precision === "address" || precision === "street") && hit.type !== null && AREA_TYPES.has(hit.type);
      if (fallback) precision = "district"; // an address query that fell back to a suburb/village centroid
      return { lat: hit.lat, lng: hit.lng, precision, query: q, area_fallback: fallback };
    }
  }
  return null;
}
