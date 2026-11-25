/**
 * Scrape all new-building projects from karucapatoxic.am (Next.js RSC payloads).
 *
 * Output: ../web/data/karucapatoxic.json — list of normalized project dicts.
 *
 * Also hosts the small helpers `extra_sources.ts` and `enrich_websites.ts` share: `rawDecode`, `mapPool`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { request, writeText } from "./fetch.ts";
import { pyCompare, pyDumps } from "./pycompat.ts";
import { pyStrip, truthy } from "./textutil.ts";

/** Loose JSON from the site; the project data is untyped dicts. */
export type Json = any;

export const BASE = "https://karucapatoxic.am";
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36";
const HERE = import.meta.dirname;
/** Output file and page cache; tests point them at a temporary directory. */
export const PATHS = { out: join(HERE, "..", "web", "data", "karucapatoxic.json"), cache: join(HERE, ".cache") };

/**
 * `items.map(fn)` with at most `limit` calls in flight (a bounded `ThreadPoolExecutor.map`): results keep
 * the input order and the first rejection propagates.
 */
export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * `json.JSONDecoder().raw_decode(text, start)`: the JSON value beginning exactly at `start` and the index
 * just past it. Throws `SyntaxError` when no valid value starts there (`NaN`/`Infinity` are not accepted).
 */
export function rawDecode(text: string, start = 0): [Json, number] {
  const first = text[start];
  let end = start;
  if (first === "{" || first === "[") {
    let depth = 0;
    let inString = false;
    for (; end < text.length; end++) {
      const ch = text[end]!;
      if (inString) {
        if (ch === "\\") end++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{" || ch === "[") depth++;
      else if ((ch === "}" || ch === "]") && --depth === 0) break;
    }
    if (depth !== 0 || end >= text.length) throw new SyntaxError("unterminated JSON value");
    end++;
  } else if (first === '"') {
    for (end = start + 1; end < text.length && text[end] !== '"'; end++) if (text[end] === "\\") end++;
    if (end >= text.length) throw new SyntaxError("unterminated JSON string");
    end++;
  } else {
    const m = /^(?:-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?|true|false|null)/.exec(text.slice(start, start + 400));
    if (!m) throw new SyntaxError("no JSON value");
    end = start + m[0].length;
  }
  return [JSON.parse(text.slice(start, end)), end];
}

/** Python `a or b or ...`: the first truthy operand, else the last one. */
function or(...values: Json[]): Json {
  for (const v of values) if (truthy(v)) return v;
  return values[values.length - 1];
}

const isDict = (v: unknown): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);
/** `dict.get(key)`: the value, `null` when absent. */
const get = (o: Json, key: string): Json => o?.[key] ?? null;
const first10 = (s: string): string => Array.from(s).slice(0, 10).join("");

/** Fetch a page with on-disk caching (a cached file under 1000 bytes is refetched). */
export async function fetch(path: string): Promise<string> {
  const cf = join(PATHS.cache, path.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") + ".html");
  if (existsSync(cf) && statSync(cf).size > 1000) return readFileSync(cf, "utf8");
  try {
    const html = await request(BASE + path, { headers: { "User-Agent": UA }, timeout: 30 });
    writeText(cf, html);
    return html;
  } catch (e) {
    throw new Error(`fetch ${path} failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** Concatenate the Next.js flight payload chunks embedded in the HTML. */
export function rscText(html: string): string {
  const parts = [...html.matchAll(/self\.__next_f\.push\(\[1,(".*?")\]\)<\/script>/gs)];
  return parts.map((m) => JSON.parse(m[1]!) as string).join("");
}

/** The JSON objects whose text starts at each occurrence of `anchor`. */
export function iterObjects(txt: string, anchor: string): Json[] {
  const out: Json[] = [];
  for (let i = txt.indexOf(anchor); i !== -1; i = txt.indexOf(anchor, i + anchor.length)) {
    let obj: Json;
    try {
      [obj] = rawDecode(txt, i);
    } catch {
      continue;
    }
    if (isDict(obj)) out.push(obj);
  }
  return out;
}

export async function listBuildings(): Promise<Json[]> {
  const txt = rscText(await fetch("/en"));
  const i = txt.indexOf('"listBuildings":[');
  if (i < 0) throw new Error("listBuildings not found on /en");
  return rawDecode(txt, i + '"listBuildings":'.length)[0];
}

/** Marker position from a Google Maps embed's base64 `!2z` DMS label (e.g. 40°14'52.6"N 44°30'56.8"E). */
export function markerFromEmbed(url: string | null | undefined): [number | null, number | null] {
  const m = /!2z([A-Za-z0-9+/_-]+=*)/.exec(url || "");
  if (!m) return [null, null];
  const data = m[1]!.replace(/=+$/, "");
  if (data.length % 4 === 1) return [null, null];
  const label = Buffer.from(data.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8");
  const dms = [...label.matchAll(/([0-9]+)°([0-9]+)'([0-9.]+)"([NSEW])/g)];
  if (dms.length !== 2) return [null, null];
  const vals: { lat?: number; lng?: number } = {};
  for (const [, deg, mins, sec, hemi] of dms) {
    const seconds = Number(sec);
    if (Number.isNaN(seconds)) throw new Error(`could not convert string to float: '${sec}'`);
    const v = Number(deg) + Number(mins) / 60 + seconds / 3600;
    vals[hemi === "N" || hemi === "S" ? "lat" : "lng"] = hemi === "S" || hemi === "W" ? -v : v;
  }
  return [vals.lat ?? null, vals.lng ?? null];
}

/** Viewport centre of a Google Maps embed (offset from the marker; use `markerFromEmbed` first). */
export function coordsFromEmbed(url: string | null | undefined): [number | null, number | null] {
  if (!url) return [null, null];
  const lng = /!2d(-?[0-9]+\.[0-9]+)/.exec(url);
  const lat = /!3d(-?[0-9]+\.[0-9]+)/.exec(url);
  return lat && lng ? [Number(lat[1]), Number(lng[1])] : [null, null];
}

/** The full building object, JSON-LD listing and breadcrumb for one project. */
export async function buildingDetail(bid: string): Promise<{ detail: Json; ld: Json; crumbs: Json[] }> {
  const html = await fetch(`/en/${bid}`);
  const txt = rscText(html);
  const detail: Json = {};
  const objects = iterObjects(txt, `{"id":"${bid}"`).sort((a, b) => Object.keys(a).length - Object.keys(b).length);
  for (const o of objects) {
    for (const [k, v] of Object.entries(o)) {
      const empty = v === null || v === "" || (Array.isArray(v) && !v.length) || (isDict(v) && !Object.keys(v).length);
      if (!empty) detail[k] = v;
    }
  }
  let ld: Json = {};
  let crumbs: Json[] = [];
  for (const m of html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)) {
    let j: Json;
    try {
      j = JSON.parse(m[1]!);
    } catch {
      continue;
    }
    if (!isDict(j)) continue;
    if (j["@type"] === "RealEstateListing") ld = j;
    else if (j["@type"] === "BreadcrumbList") crumbs = (j.itemListElement ?? []).map((e: Json) => get(e, "name"));
  }
  return { detail, ld, crumbs };
}

export async function developerInfo(slug: string): Promise<Json> {
  const txt = rscText(await fetch(`/en/${slug}`));
  for (const o of iterObjects(txt, '{"id":')) if (o.url === slug && "name" in o) return o;
  return {};
}

/** `s.strip()` when that leaves something, else null. */
export function clean(s: Json): string | null {
  return typeof s === "string" && pyStrip(s) ? pyStrip(s) : null;
}

/** One normalized project from a listing entry `base` and its detail page data `extra`. */
export function normalize(base: Json, extra: { detail: Json; ld: Json; crumbs: Json[] }): Json {
  const { detail: d, ld } = extra;
  const about = ld.about ?? {};
  const geo = about.geo || {};
  const embed = or(get(d, "googleMap"), get(base, "googleMap"));
  let [lat, lng] = markerFromEmbed(embed);
  if (lat === null) [lat, lng] = [get(geo, "latitude"), get(geo, "longitude")];
  if (lat === null) [lat, lng] = coordsFromEmbed(embed);
  const addr = about.address ?? {};
  const provider = ld.provider ?? {};
  const price = or(get(d, "price"), get(base, "price"), {});
  const social: Record<string, string> = {};
  for (const k of ["facebook", "instagram", "telegram", "youtube", "tiktok"]) {
    const v = clean(get(d, k));
    if (v) social[k] = v;
  }
  const slugTail = String(provider.url || "").replace(/\/+$/, "");
  const slug = slugTail.slice(slugTail.lastIndexOf("/") + 1);
  return {
    id: `kp-${base.id}`,
    source: "karucapatoxic",
    source_url: `${BASE}/en/${base.id}`,
    title: or(clean(get(base, "title_en")), clean(get(base, "title_ru")), clean(get(base, "title_am"))),
    title_am: clean(get(base, "title_am")),
    title_ru: clean(get(base, "title_ru")),
    developer: clean(get(provider, "name")),
    developer_slug: slug || null,
    region: clean(get(addr, "addressRegion")),
    district: or(clean(get(addr, "addressLocality")), extra.crumbs.length > 2 ? extra.crumbs[1] : null),
    address: or(clean(get(d, "address_en")), clean(get(base, "address_en"))),
    sales_address: clean(get(d, "sales_address_en")),
    lat,
    lng,
    price_m2_min: get(price, "min"),
    price_m2_max: get(price, "max"),
    currency: get(price, "currency"),
    min_apartment_price: or(get(d, "minApartmentPrice"), get(base, "minApartmentPrice")) ?? null,
    min_area_m2: get(base, "minApartmentPriceSquare"),
    completion: first10(or(get(d, "endDate"), get(base, "endDate"), "")) || null,
    start: first10(or(get(d, "startDate"), "")) || null,
    sold_out: truthy(get(d, "soldOut")),
    address_am: clean(get(d, "address_am")),
    property_condition: get(d, "propertyCondition"),
    prices_by_floor: (d.prices || [])
      .filter((x: Json) => isDict(x) && truthy(x.price))
      .map((x: Json) => ({ floors: clean(get(x, "floors")), rooms: clean(get(x, "rooms")), price: get(x, "price") })),
    prices_by_rooms: (d.pricesByType || []).filter(isDict),
    floors: clean(get(d, "floors")),
    active: get(base, "active"),
    is_new: get(base, "new"),
    type: get(base, "type"),
    income_tax_refund: or(get(d, "incomeTaxRefund"), get(base, "incomeTaxRefund")) === "yes",
    renovation: typeof d.renovation === "string" ? clean(d.renovation) : get(d, "renovation"),
    phones: d.phones || [],
    email: clean(get(d, "email")),
    website: clean(get(d, "link")),
    social,
    working_hours: d.workingHours || [],
    images: or(get(base, "images"), get(d, "images"), []),
    videos: (d.videos || []).filter((v: Json) => typeof v === "string"),
    description: clean(get(ld, "description")),
    popularity: get(base, "gaActiveUsers"),
    price_updated: first10(or(get(d, "priceUpdated"), "")) || null,
  };
}

export async function main(): Promise<number> {
  const buildings = await listBuildings();
  console.error(`${buildings.length} buildings listed`);
  const extras = await mapPool(buildings, 4, (b) => buildingDetail(b.id));
  const projects = buildings.map((b, i) => normalize(b, extras[i]!));
  const slugs = [...new Set<string>(projects.map((p) => p.developer_slug).filter(Boolean))].sort(pyCompare);
  const found = await mapPool(slugs, 4, developerInfo);
  const devs = new Map(slugs.map((s, i) => [s, found[i]!]));
  for (const p of projects) {
    const dev = devs.get(p.developer_slug || "") ?? {};
    p.developer_website = clean(get(dev, "link"));
    p.developer_logo = typeof dev.logo === "string" && dev.logo.startsWith("/") ? BASE + dev.logo : get(dev, "logo");
    p.developer_about = isDict(dev.description) ? get(dev.description, "en") : null;
  }
  writeText(PATHS.out, pyDumps(projects, { ensureAscii: false, indent: 1 }));
  const missing = projects.filter((p) => p.lat === null).length;
  console.error(`wrote ${projects.length} projects (${missing} without coords), ${devs.size} developers -> ${PATHS.out}`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
