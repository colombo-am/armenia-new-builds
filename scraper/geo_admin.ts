/**
 * Assign canonical province (marz), Yerevan district / town names to coordinates using OSM boundaries.
 *
 * Boundary sources (downloaded once via Overpass into scraper/geo/):
 *   admin_raw.json   - Armenia relations admin_level 4 (provinces), 6/8 (towns / communities)
 *   yerevan_raw.json - relations inside Yerevan, admin_level 5 (12 districts)
 *
 * Python regexes are `\w`/`\b`-aware of Unicode; JS `\b` is not, so every pattern below spells word
 * boundaries with `B` and is compiled with the `iu` flags.
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GEO = join(dirname(fileURLToPath(import.meta.url)), "geo");
const CANONICAL: Record<string, string> = {
  "Norq Marash": "Nork-Marash", "Nor Norq": "Nor Nork", "Qanaqer-Zeytun": "Kanaker-Zeytun",
  "Tsakhkadzor": "Tsaghkadzor", "Vagharshapat": "Vagharshapat (Etchmiadzin)",
};
const TOWN_ALIASES = new Map<string, string | null>([
  ["tsakhkadzor", "Tsaghkadzor"], ["etchmiadzin", "Vagharshapat (Etchmiadzin)"], ["echmiadzin", "Vagharshapat (Etchmiadzin)"],
  ["vagharshapat", "Vagharshapat (Etchmiadzin)"], ["էջմիածին", "Vagharshapat (Etchmiadzin)"], ["dzorakhbyur", "Dzoraghbyur"],
  ["կոտայք", null], ["kotayk", null], ["yerevan", null], ["armenia", null],
]);

/** Unicode word boundary (Python's `\b`): between a `[\p{L}\p{N}_]` character and anything else. */
const W = "[\\p{L}\\p{N}_]";
export const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;

export const PY_SPACE = "[\\t-\\r\\u001c-\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const PY_STRIP = new RegExp(`^${PY_SPACE}+|${PY_SPACE}+$`, "gu");

/** Python's `str.strip()`: whitespace per `str.isspace`, which differs from JS `trim` at U+FEFF, U+0085 and U+001C-U+001F. */
export function pyStrip(s: string): string {
  return s.replace(PY_STRIP, "");
}

export type Ring = [number, number][];
interface Box { minX: number; minY: number; maxX: number; maxY: number }
interface PreparedRing { ring: Ring; box: Box }
/** Multipolygon with outer rings minus inner rings and a bbox for quick rejection. */
export interface Area { outers: PreparedRing[]; holes: PreparedRing[]; box: Box }
interface OsmMember { type?: string; role?: string; geometry?: { lat: number; lon: number }[] | null }
interface OsmElement { tags?: Record<string, string>; members?: OsmMember[] }

const sameXY = (a: [number, number], b: [number, number]): boolean => a[0] === b[0] && a[1] === b[1];
const xyKey = (p: [number, number]): string => `${p[0]},${p[1]}`;

function boxOf(ring: Ring): Box {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of ring) {
    if (x < box.minX) box.minX = x;
    if (x > box.maxX) box.maxX = x;
    if (y < box.minY) box.minY = y;
    if (y > box.maxY) box.maxY = y;
  }
  return box;
}

/**
 * Closed rings formed by joining ways at their end points (the job of shapely's `linemerge` +
 * `polygonize`). Chains that never close are dropped, like polygonize drops dangles. At a node shared
 * by more than two ways the join is greedy; the committed boundaries have none.
 */
export function assembleRings(lines: Ring[]): Ring[] {
  const rings: Ring[] = [];
  const open: Ring[] = [];
  for (const line of lines) {
    if (sameXY(line[0]!, line[line.length - 1]!)) rings.push([...line]);
    else open.push(line);
  }
  const byEnd = new Map<string, number[]>();
  open.forEach((line, i) => {
    for (const end of [line[0]!, line[line.length - 1]!]) {
      const k = xyKey(end);
      byEnd.set(k, [...(byEnd.get(k) ?? []), i]);
    }
  });
  const used = new Set<number>();
  const extend = (chain: Ring): boolean => {
    for (;;) {
      const tail = chain[chain.length - 1]!;
      if (chain.length > 1 && sameXY(chain[0]!, tail)) return true;
      const next = (byEnd.get(xyKey(tail)) ?? []).find((i) => !used.has(i));
      if (next === undefined) return false;
      used.add(next);
      const line = open[next]!;
      const forward = sameXY(line[0]!, tail);
      chain.push(...(forward ? line : [...line].reverse()).slice(1));
    }
  };
  open.forEach((line, i) => {
    if (used.has(i)) return;
    used.add(i);
    let chain: Ring = [...line];
    if (extend(chain)) rings.push(chain);
    else {
      chain = chain.reverse();
      if (extend(chain)) rings.push(chain);
    }
  });
  return rings.filter((r) => r.length >= 4);
}

const prepare = (ring: Ring): PreparedRing => ({ ring, box: boxOf(ring) });

/** The relation's multipolygon (outer rings minus inner rings), or null when no outer ring closes. */
export function _relationPolygon(el: OsmElement): Area | null {
  const outers: Ring[] = [];
  const inners: Ring[] = [];
  for (const m of el.members ?? []) {
    const geometry = m.geometry ?? [];
    if (m.type !== "way" || geometry.length < 2) continue;
    (m.role === "inner" ? inners : outers).push(geometry.map((p): [number, number] => [p.lon, p.lat]));
  }
  const outerRings = assembleRings(outers).map(prepare);
  if (!outerRings.length) return null;
  const holes = assembleRings(inners).map(prepare);
  const boxes = outerRings.map((r) => r.box);
  const box = {
    minX: Math.min(...boxes.map((b) => b.minX)), minY: Math.min(...boxes.map((b) => b.minY)),
    maxX: Math.max(...boxes.map((b) => b.maxX)), maxY: Math.max(...boxes.map((b) => b.maxY)),
  };
  return { outers: outerRings, holes, box };
}

const OUTSIDE = 0;
const INSIDE = 1;
const BOUNDARY = 2;

/**
 * Even-odd ray casting; a point lying exactly on an edge (collinear in floating point, vertices
 * included) is `BOUNDARY`, which shapely's `contains` treats as outside. Points that sit on an edge
 * only up to rounding noise may fall either way, as they may in GEOS.
 */
function ringSide({ ring, box }: PreparedRing, x: number, y: number): number {
  if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) return OUTSIDE;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((x - xi) * (yj - yi) === (y - yi) * (xj - xi) && x >= Math.min(xi, xj) && x <= Math.max(xi, xj) && y >= Math.min(yi, yj) && y <= Math.max(yi, yj)) return BOUNDARY;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside ? INSIDE : OUTSIDE;
}

/** Whether (x = lng, y = lat) lies strictly inside some outer ring and not inside or on any hole. */
export function areaContains(area: Area, x: number, y: number): boolean {
  const { box } = area;
  if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) return false;
  return area.outers.some((r) => ringSide(r, x, y) === INSIDE) && !area.holes.some((r) => ringSide(r, x, y) !== OUTSIDE);
}

function _name(tags: Record<string, string>): string {
  const n = (tags["name:en"] || tags["name"] || "").replace(/\s+Province(?=\n?$)/, "");
  return Object.hasOwn(CANONICAL, n) ? CANONICAL[n]! : n;
}

type Layer = "province" | "district" | "town";
let _layerCache: Record<Layer, [string, Area][]> | null = null;

function _layers(): Record<Layer, [string, Area][]> {
  if (_layerCache) return _layerCache;
  const layers: Record<Layer, [string, Area][]> = { province: [], district: [], town: [] };
  const sources: [string, Record<string, Layer>][] = [
    ["admin_raw.json", { "4": "province", "6": "town", "8": "town" }],
    ["yerevan_raw.json", { "5": "district" }],
  ];
  for (const [fname, levels] of sources) {
    const f = join(GEO, fname);
    if (!existsSync(f)) continue;
    const elements: OsmElement[] = JSON.parse(readFileSync(f, "utf8")).elements ?? [];
    for (const el of elements) {
      const level = el.tags?.["admin_level"];
      const layer = level === undefined ? undefined : levels[level];
      if (!layer) continue;
      const area = _relationPolygon(el);
      if (area) layers[layer].push([_name(el.tags!), area]);
    }
  }
  return (_layerCache = layers);
}

/** Name of the first area of `layer` containing the point, or null. */
export function _lookup(layer: Layer, lng: number, lat: number): string | null {
  return _layers()[layer].find(([, area]) => areaContains(area, lng, lat))?.[0] ?? null;
}

export const PROVINCES = new Set(["yerevan", "kotayk", "ararat", "armavir", "aragatsotn", "tavush", "lori", "shirak", "syunik", "vayots dzor", "gegharkunik"]);
export const YEREVAN_DISTRICT_WORDS = new RegExp(
  "avan|davtashen|arabkir|kentron|ajapnyak|nork|zeytun|zeytoun|malat|shengavit|erebuni|nubarashen|" +
    "արաբկիր|ավան|կենտրոն|դավթաշեն|աջափնյակ|նորք|զեյթուն|մալաթիա|центр|арабкир|норк|зейтун", "iu");

export const PROVINCE_NAMES: Record<string, string> = {
  "Yerevan": "yerevan|երևան|ереван", "Kotayk": "kotayk|կոտայք|котайк", "Ararat": "ararat province|ararat region|արարատի մարզ|араратск",
  "Armavir": "armavir|արմավիր|армавир", "Aragatsotn": "aragatsotn|արագածոտն|арагацотн", "Tavush": "tavush|տավուշ|тавуш",
  "Lori": `${B}lori${B}|լոռի|лори`, "Shirak": "shirak|շիրակ|ширак", "Syunik": "syunik|սյունիք|сюник",
  "Vayots Dzor": "vayots|վայոց|вайоц", "Gegharkunik": "gegharkunik|գեղարքունիք|гегаркуник",
};

const compile = (patterns: Record<string, string>): [string, RegExp][] => Object.entries(patterns).map(([n, p]) => [n, new RegExp(p, "iu")]);
const PROVINCE_RES = compile(PROVINCE_NAMES);

/** Province explicitly named in free text (excluding Yerevan, which appears in many suburban addresses). */
export function provinceHint(text: string | null | undefined): string | null {
  const found = PROVINCE_RES.filter(([name, re]) => name !== "Yerevan" && re.test(text || "")).map(([name]) => name);
  return found.length === 1 ? found[0]! : null;
}

export const DISTRICT_PATTERNS: Record<string, string> = {
  "Arabkir": "arabkir|արաբկիր|арабкир", "Kentron": "kentron|կենտրոն|кентрон", "Ajapnyak": "ajapnyak|աջափնյակ|аджапняк",
  "Avan": `${B}avan${B}|ավան|аван`, "Davtashen": "davtashen|դավթաշեն|давташен", "Erebuni": "erebuni|էրեբունի|эребуни",
  "Kanaker-Zeytun": "kanaker|zeytun|zeytoun|qanaqer|քանաքեռ|զեյթուն|канакер|зейтун", "Malatia-Sebastia": "malat|մալաթիա|малатия",
  "Nor Nork": "nor[\\s-]?nor[kq]|նոր նորք|нор[\\s-]норк", "Nork-Marash": "nor[kq][\\s-]marash|նորք[\\s-]մարաշ|норк[\\s-]мараш",
  "Nubarashen": "nubarashen|նուբարաշեն|нубарашен", "Shengavit": "shengavit|շենգավիթ|шенгавит",
};
export const TOWN_PATTERNS: Record<string, string> = {
  "Arinj": "arinj|առինջ|аринж", "Abovyan": `${B}abovyan${B}(?!\\s+(st|street|district|փ))|աբովյան քաղաք`, "Tsaghkadzor": "tsa[gk]h?kadzor|ծաղկաձոր|цахкадзор",
  "Dilijan": "dilijan|դիլիջան|дилижан", "Jrvezh": "jrvezh|djrvezh|ջրվեժ|джрвеж", "Zovuni": "zovuni|զովունի|зовуни",
  "Masis": `${B}masis${B}|մասիս|масис`, "Vagharshapat": "echmiadzin|etchmiadzin|vagharshapat|էջմիածին|вагаршапат",
};
const DISTRICT_RES = compile(DISTRICT_PATTERNS);
const TOWN_RES = compile(TOWN_PATTERNS);

/** (province, district/town) explicitly named in an address string, when unambiguous. */
export function mentionedPlace(text: string | null | undefined): [string | null, string | null] {
  const t = text || "";
  const towns = TOWN_RES.filter(([, re]) => re.test(t)).map(([n]) => n);
  if (towns.length === 1) return [null, towns[0]!];
  const districts = DISTRICT_RES.filter(([, re]) => re.test(t)).map(([n]) => n);
  if (districts.length === 1 && !towns.length) return ["Yerevan", districts[0]!];
  return [null, null];
}

const TOWN_WORDS = new RegExp(`${B}(province|region|marz|community|city|town|village)${B}|քաղաք|համայնք|մարզ|село|город`, "giu");

/** Canonical town name from free-text source values; null for province names or Yerevan districts. */
export function normalizeTown(name: string | null | undefined): string | null {
  if (!name) return null;
  const n = pyStrip(name.replace(/\([^)]*\)/gu, ""));
  let parts = n.split(",").map(pyStrip).filter(Boolean);
  parts = parts.map((x) => pyStrip(x.replace(TOWN_WORDS, "")));
  parts = parts.filter((x) => x && !PROVINCES.has(x.toLowerCase()));
  if (!parts.length) return null;
  const last = parts[parts.length - 1]!;
  const key = last.toLowerCase();
  if (TOWN_ALIASES.has(key)) return TOWN_ALIASES.get(key)!;
  if (YEREVAN_DISTRICT_WORDS.test(key) && !key.includes("arinj") && !key.includes("առինջ")) return null;
  const [head = ""] = last;
  return head.toUpperCase() + last.slice(head.length);
}

/**
 * Return (province, district_or_town) for a coordinate.
 *
 * In Yerevan the second value is one of the 12 administrative districts; elsewhere it is the
 * OSM town polygon if the point falls in one, otherwise the normalized source town name.
 */
export function locate(lat: number, lng: number, fallbackTown: string | null = null): [string | null, string | null] {
  const province = _lookup("province", lng, lat);
  if (province === "Yerevan") return [province, _lookup("district", lng, lat) ?? "Yerevan"];
  return [province, _lookup("town", lng, lat) ?? normalizeTown(fallbackTown) ?? `${province ?? "None"} (other)`];
}
