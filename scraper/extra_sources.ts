/**
 * Scrape Armenian new-building projects from sources other than karucapatoxic.am.
 *
 * Sources: geoln.com, construction.am, yerevan.etagi.com, dignisi.am, ac-box.com, newcity.am.
 * Output: ./extra_sources.json — list of normalized project dicts (see `blank()`).
 * Only items with coordinates or a street address are kept.
 *
 * Python's `\s`, `\d`, `\w` and `\b` are Unicode-aware, so the patterns spell them out
 * (`PY_SPACE`, `\p{Nd}`, `[\p{L}\p{N}_]`, lookarounds) and every `.` that Python leaves without
 * DOTALL is `[^\n]`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { decodeHTML } from "entities";
import { INTERVALS, request, writeText } from "./fetch.ts";
import { type Json, rawDecode } from "./karucapatoxic.ts";
import { clock, pyCompare, pyDumps, pyRound, title as pyTitle } from "./pycompat.ts";
import { PY_SPACE, pyStrip, truthy } from "./textutil.ts";

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36";
const HERE = import.meta.dirname;
/** Output file and page cache; tests point them at a temporary directory. */
export const PATHS = { out: join(HERE, "extra_sources.json"), cache: join(HERE, ".cache_extra") };
export const DELAY = 0.6;
/** lat_min, lat_max, lng_min, lng_max */
export const ARMENIA_BBOX = [38.8, 41.35, 43.4, 46.7] as const;

const SP = PY_SPACE;
const WS_RUN = new RegExp(`[${SP}]+`, "gu");
const WORD = String.raw`[\p{L}\p{N}_]`;
const NOT_WORD = `(?!${WORD})`;
const ND = /^\p{Nd}$/u;

/** Python's `re.escape` for the characters that matter in a `u`-mode pattern. */
export function escapeRe(s: string): string {
  return s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

const SENTINEL = "\uffff";
const NUMERIC_REF = /&#(?:([0-9]+)|[xX]([0-9a-fA-F]+));?/g;

/** `html.unescape`: `decodeHTML`, except that Python drops references to control and non-characters (`&#1;`, `&#xFFFE;`). */
export function unescape(s: string): string {
  const marked = s.replace(NUMERIC_REF, (ref, dec?: string, hex?: string) => {
    const cp = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
    const dropped = (cp >= 1 && cp <= 8) || cp === 0xb || (cp >= 0xe && cp <= 0x1f) || cp === 0x7f || (cp >= 0xfdd0 && cp <= 0xfdef) || (cp <= 0x10ffff && (cp & 0xfffe) === 0xfffe);
    return dropped ? SENTINEL : ref;
  });
  return decodeHTML(marked).replaceAll(SENTINEL, "");
}

const isDict = (v: unknown): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);
/** `dict.get(key)`: the value, `null` when absent. */
const get = (o: Json, key: string): Json => o?.[key] ?? null;
/** `dict.get(key, default)`: the default only when the key is absent (an explicit null stays). */
const dget = (o: Json, key: string, def: Json): Json => (o !== null && typeof o === "object" && key in o ? o[key] : def);
/** Python `a or b or ...`: the first truthy operand, else the last one. */
function or(...values: Json[]): Json {
  for (const v of values) if (truthy(v)) return v;
  return values[values.length - 1];
}
const cps = (s: string): string[] => Array.from(s);
const len = (s: string): number => cps(s).length;

/** Python `s[start:end]` on code points. */
export function pySlice(s: string, start?: number, end?: number): string {
  const a = cps(s);
  const fix = (i: number | undefined, dflt: number): number => (i === undefined ? dflt : i < 0 ? Math.max(0, a.length + i) : Math.min(i, a.length));
  return a.slice(fix(start, 0), fix(end, a.length)).join("");
}

/** Python `s.find(sub)`: a code-point index, -1 when absent. */
function pyFind(s: string, sub: string): number {
  const i = s.indexOf(sub);
  return i < 0 ? -1 : len(s.slice(0, i));
}

const ND_CACHE = new Map<number, string>();
/** Replace every Unicode decimal digit by its ASCII digit, as Python's `int()` / `float()` read them. */
export function asciiDigits(s: string): string {
  return s.replace(/\p{Nd}/gu, (ch) => {
    const cp = ch.codePointAt(0)!;
    let digit = ND_CACHE.get(cp);
    if (digit === undefined) {
      let start = cp;
      while (ND.test(String.fromCodePoint(start - 1))) start--;
      digit = String((cp - start) % 10);
      ND_CACHE.set(cp, digit);
    }
    return digit;
  });
}

const FLOAT_TEXT = /^[+-]?(?:(?:\d+(?:_\d+)*)(?:\.(?:\d+(?:_\d+)*)?)?|\.\d+(?:_\d+)*)(?:[eE][+-]?\d+(?:_\d+)*)?$/;

/** Python `float(v)`; null where Python raises `TypeError` / `ValueError`. */
export function pyFloat(v: Json): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return Number(v);
  if (typeof v !== "string") return null;
  const s = asciiDigits(pyStrip(v));
  if (FLOAT_TEXT.test(s)) return Number(s.replaceAll("_", ""));
  const word = /^([+-]?)(inf|infinity|nan)$/i.exec(s);
  if (!word) return null;
  return /^nan$/i.test(word[2]!) ? NaN : word[1] === "-" ? -Infinity : Infinity;
}

/** Python `int(v)`; null where Python raises `TypeError` / `ValueError` / `OverflowError`. */
export function pyInt(v: Json): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v === "boolean") return Number(v);
  if (typeof v !== "string") return null;
  const s = asciiDigits(pyStrip(v));
  return /^[+-]?\d+(?:_\d+)*$/.test(s) ? Number(s.replaceAll("_", "")) : null;
}

/** `str(v)` for JSON scalars. */
export function pyStr(v: Json): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

const USES_RELATIVE = new Set(["", "ftp", "http", "gopher", "nntp", "imap", "wais", "file", "https", "shttp", "mms", "prospero", "rtsp", "rtsps", "rtspu", "sftp", "svn", "svn+ssh", "ws", "wss"]);
const USES_NETLOC = new Set(["", "ftp", "http", "gopher", "nntp", "telnet", "imap", "wais", "file", "mms", "https", "shttp", "snews", "prospero", "rtsp", "rtsps", "rtspu", "rsync", "svn", "svn+ssh", "sftp", "nfs", "git", "git+ssh", "ws", "wss", "itms-services"]);
const USES_PARAMS = new Set(["", "ftp", "hdl", "prospero", "http", "imap", "https", "shttp", "rtsp", "rtsps", "rtspu", "sip", "sips", "mms", "sftp", "tel"]);

/** The six components of `urllib.parse.urlparse`. */
export interface UrlParts {
  scheme: string;
  netloc: string;
  path: string;
  params: string;
  query: string;
  fragment: string;
}

/** `urllib.parse.urlparse(url, scheme)` (Python 3.12): no normalisation, `%` escapes untouched. */
export function urlparse(url: string, scheme = ""): UrlParts {
  url = url.replace(/^[\x00-\x20]+/, "").replace(/[\t\r\n]/g, "");
  scheme = scheme.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "").replace(/[\t\r\n]/g, "");
  let netloc = "";
  let query = "";
  let fragment = "";
  const i = url.indexOf(":");
  if (i > 0 && /^[A-Za-z]/.test(url) && /^[A-Za-z0-9+\-.]*$/.test(url.slice(0, i))) {
    scheme = url.slice(0, i).toLowerCase();
    url = url.slice(i + 1);
  }
  if (url.startsWith("//")) {
    const ends = ["/", "?", "#"].map((c) => url.indexOf(c, 2)).filter((p) => p >= 0);
    const end = ends.length ? Math.min(...ends) : url.length;
    netloc = url.slice(2, end);
    url = url.slice(end);
  }
  if (url.includes("#")) [url, fragment] = [url.slice(0, url.indexOf("#")), url.slice(url.indexOf("#") + 1)];
  if (url.includes("?")) [url, query] = [url.slice(0, url.indexOf("?")), url.slice(url.indexOf("?") + 1)];
  let params = "";
  if (USES_PARAMS.has(scheme) && url.includes(";")) {
    const at = url.includes("/") ? url.indexOf(";", url.lastIndexOf("/")) : url.indexOf(";");
    if (at >= 0) [url, params] = [url.slice(0, at), url.slice(at + 1)];
  }
  return { scheme, netloc, path: url, params, query, fragment };
}

function urlunparse({ scheme, netloc, path, params, query, fragment }: UrlParts): string {
  let url = params ? `${path};${params}` : path;
  if (netloc) url = "//" + netloc + (url && !url.startsWith("/") ? "/" : "") + url;
  else if (url.startsWith("//")) url = "//" + url;
  else if (scheme && USES_NETLOC.has(scheme) && (!url || url.startsWith("/"))) url = "//" + url;
  if (scheme) url = scheme + ":" + url;
  if (query) url += "?" + query;
  if (fragment) url += "#" + fragment;
  return url;
}

/** `urllib.parse.urljoin(base, url)` (Python 3.12); unlike `new URL` it leaves case, spaces and non-ASCII alone. */
export function urljoin(base: string, url: string): string {
  if (!base) return url;
  if (!url) return base;
  const b = urlparse(base);
  const u = urlparse(url, b.scheme);
  if (u.scheme !== b.scheme || !USES_RELATIVE.has(u.scheme)) return url;
  if (USES_NETLOC.has(u.scheme)) {
    if (u.netloc) return urlunparse(u);
    u.netloc = b.netloc;
  }
  if (!u.path && !u.params) {
    u.path = b.path;
    u.params = b.params;
    if (!u.query) u.query = b.query;
    return urlunparse(u);
  }
  const baseParts = b.path.split("/");
  if (baseParts[baseParts.length - 1] !== "") baseParts.pop();
  let segments: string[];
  if (u.path.startsWith("/")) segments = u.path.split("/");
  else {
    segments = [...baseParts, ...u.path.split("/")];
    segments = [...segments.slice(0, 1), ...segments.slice(1, -1).filter(Boolean), ...segments.slice(Math.max(1, segments.length - 1))];
  }
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === "..") resolved.pop();
    else if (seg !== ".") resolved.push(seg);
  }
  const last = segments[segments.length - 1];
  if (last === "." || last === "..") resolved.push("");
  u.path = resolved.join("/") || "/";
  return urlunparse(u);
}

/** Fetch `url` as text with on-disk cache, polite delay and retry/backoff; "" when every attempt fails. */
export async function fetch(url: string): Promise<string> {
  const cf = join(PATHS.cache, url.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 180) + ".html");
  if (existsSync(cf) && statSync(cf).size > 500) return readFileSync(cf, "utf8");
  try {
    const text = await request(url, { headers: { "User-Agent": UA, "Accept-Language": "en,ru;q=0.8" }, timeout: 40 });
    if (text.slice(0, 2000).includes("<title>Bot Verification</title>")) {
      console.error(`  ! bot verification (captcha) at ${url}; not solving it`);
      return "";
    }
    writeText(cf, text);
    return text;
  } catch (e) {
    console.error(`  ! fetch failed ${url}: ${e instanceof Error ? e.message : String(e)}`);
    return "";
  }
}

/** An empty record in the output schema. */
export function blank(source: string, url: string): Json {
  return {
    source, source_url: url, title: "", developer: "", developer_url: "",
    city: "", district: "", address: "", lat: null, lng: null,
    price_min_usd_m2: null, price_min_amd_m2: null, price_currency_raw: "",
    completion: null, status: null, floors: "", type: null, phones: [],
    email: "", website: "", social: {}, images: [], videos: [], description: "",
  };
}

const SCRIPT_BLOCK = new RegExp(String.raw`<(script|style|svg)${NOT_WORD}.*?</\1>`, "gsu");
const BREAKS = new RegExp(String.raw`<br[${SP}]*/?>|</(p|li|div|h\p{Nd})>`, "gu");
const BLANK_LINES = new RegExp(String.raw`\n[${SP}]*\n+`, "gu");

/** HTML fragment -> collapsed plain text. */
export function stripTags(s: string | null | undefined): string {
  let t = (s || "").replace(SCRIPT_BLOCK, " ");
  t = t.replace(BREAKS, "\n");
  t = unescape(t.replace(/<[^>]+>/gu, " "));
  return pyStrip(t.replace(BLANK_LINES, "\n").replace(/[ \t\r\f\v]+/gu, " "));
}

/** Single-line text, entities decoded (JSON-LD and API fields carry &mdash; and the like), truncated at a word boundary to at most `n` chars. */
export function short(text: string | null | undefined, n = 600): string {
  const t = pyStrip(unescape(text || "").replace(WS_RUN, " "));
  const chars = cps(t);
  if (chars.length <= n) return t;
  const cut = chars.slice(0, n - 1).join("");
  const i = cut.lastIndexOf(" ");
  return (i < 0 ? cut : cut.slice(0, i)) + "…";
}

/** Parse '1 185', '400,000', '1500.5' to a number; null if not parseable. */
export function toNum(s: Json): number | null {
  if (s === null || s === undefined) return null;
  const digits = pyStr(s).replaceAll(",", "").replace(/[^\p{Nd}.]/gu, "");
  const v = digits ? pyFloat(digits) : null;
  return v === null || Number.isNaN(v) ? null : v;
}

/** True when lat/lng fall inside Armenia's bounding box. */
export function validCoords(lat: Json, lng: Json): boolean {
  const a = pyFloat(lat);
  const b = pyFloat(lng);
  if (a === null || b === null) return false;
  return ARMENIA_BBOX[0] <= a && a <= ARMENIA_BBOX[1] && ARMENIA_BBOX[2] <= b && b <= ARMENIA_BBOX[3];
}

/** Store coordinates on `rec` only if they are inside Armenia. */
export function setCoords(rec: Json, lat: Json, lng: Json): void {
  if (validCoords(lat, lng)) {
    rec.lat = pyRound(pyFloat(lat)!, 7);
    rec.lng = pyRound(pyFloat(lng)!, 7);
  }
}

/** Store a per-m² price under the USD or AMD field based on `currency`. */
export function setPrice(rec: Json, value: Json, currency: string, raw: string): void {
  const v = toNum(value);
  if (!v) return;
  rec.price_currency_raw = pyStrip(raw);
  const cur = currency.toUpperCase();
  if (cur === "USD" || cur === "$") rec.price_min_usd_m2 = v;
  else if (cur === "AMD" || cur === "֏" || cur === "DRAM") rec.price_min_amd_m2 = v;
}

/** All parseable JSON-LD objects in a page (flattening @graph). */
export function ldJsonBlocks(page: string): Json[] {
  const out: Json[] = [];
  for (const m of page.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gsu)) {
    let d: Json;
    try {
      d = JSON.parse(m[1]!);
    } catch {
      continue;
    }
    const items = Array.isArray(d) ? d : isDict(d) ? dget(d, "@graph", [d]) : [];
    if (Array.isArray(items)) out.push(...items.filter(isDict));
  }
  return out;
}

// ---------------------------------------------------------------- geoln.com
export const GEOLN = "https://geoln.com";

/** Collect Armenian project URLs from geoln country/city listing pages. */
export async function geolnProjectUrls(): Promise<string[]> {
  const seeds = ["/ru/armenia", "/ru/armenia?page=2", "/ru/armenia/yerevan", "/ru/armenia/yerevan-new-buildings-on-map"];
  const urls = new Set<string>();
  const cities = new Set<string>();
  const project = /href="(\/ru\/armenia\/[a-z0-9-]+\/[a-z0-9-]+)"/gu;
  for (const s of seeds) {
    const page = await fetch(GEOLN + s);
    for (const m of page.matchAll(project)) urls.add(m[1]!);
    for (const m of page.matchAll(/href="(\/ru\/armenia\/[a-z0-9-]+)"/gu)) cities.add(m[1]!);
  }
  const skip = new Set(["/ru/armenia/cheap-construction-homes", "/ru/armenia/yerevan-new-buildings-on-map"]);
  for (const c of [...cities].filter((c) => !skip.has(c)).sort(pyCompare)) {
    for (const m of (await fetch(GEOLN + c)).matchAll(project)) urls.add(m[1]!);
  }
  return [...urls].map((u) => GEOLN + u).sort(pyCompare);
}

/** Value on the line(s) following `label` in geoln page text. */
export function geolnTextField(text: string, label: string): string {
  const m = new RegExp(String.raw`${escapeRe(label)}[${SP}]*\n[${SP}]*([^\n]+)(?:\n[${SP}]*(\p{Nd}{4}))?`, "u").exec(text);
  if (!m) return "";
  return [m[1], m[2]].filter(Boolean).map((x) => pyStrip(x!)).join(" ");
}

/** City slug from a geoln project URL, title-cased. */
function geolnCityFromUrl(url: string): string {
  const parts = urlparse(url).path.split("/");
  return parts.length > 3 ? pyTitle(parts[3]!.replaceAll("-", " ")) : "";
}

/** Parse one geoln project page (JSON-LD Event/FAQ + visible text). */
export async function geolnProject(url: string): Promise<Json | null> {
  const page = await fetch(url);
  if (!page) return null;
  const rec = blank("geoln", url);
  rec.type = "residential";
  for (const b of ldJsonBlocks(page)) {
    if (b["@type"] === "Event" && truthy(b.location)) {
      const loc = b.location;
      rec.title = or(rec.title, dget(loc, "name", ""));
      rec.address = or(rec.address, dget(or(get(loc, "address"), {}), "streetAddress", ""));
      const geo = or(get(loc, "geo"), {});
      if (rec.lat === null) setCoords(rec, get(geo, "latitude"), get(geo, "longitude"));
      rec.developer = or(rec.developer, dget(b, "performer", ""));
      if (truthy(b.image)) rec.images.push(urljoin(GEOLN, b.image.replaceAll(".medium.", ".large.")));
    }
    if (b["@type"] === "FAQPage") {
      for (const q of dget(b, "mainEntity", [])) {
        const ans: string = dget(or(get(q, "acceptedAnswer"), {}), "text", "");
        if ((dget(q, "name", "") + ans).includes("квадратн")) {
          const m = new RegExp(String.raw`([\p{Nd}${SP}]+)\$`, "u").exec(ans);
          if (m) setPrice(rec, m[1], "USD", ans);
        }
        if (dget(q, "name", "").includes("этаж")) {
          const m = new RegExp(String.raw`(\p{Nd}+)[${SP}]+этаж`, "u").exec(ans);
          rec.floors = m ? m[1] : rec.floors;
        }
      }
    }
  }
  rec.city = geolnCityFromUrl(url);
  const text = stripTags(pySlice(page, pyFind(page, "<body")));
  const done = geolnTextField(text, "Окончание постройки");
  rec.completion = done || null;
  const year = done ? /(\p{Nd}{4})/u.exec(done) : null;
  if (year) rec.status = pyInt(year[1])! >= clock.now().getFullYear() ? "under construction" : null;
  rec.floors = or(rec.floors, geolnTextField(text, "Этажей"));
  const descBlock = /<div[^>]*class="[^"]*(description|about)[^"]*"[^>]*>(.*?)<\/div>/su.exec(page);
  rec.description = descBlock ? short(stripTags(descBlock[2])) : "";
  const at = pyFind(page, "Рендеры");
  const gallery = at >= 0 ? pySlice(page, at, at + 8000) : "";
  for (const m of gallery.matchAll(/\/uploads\/building_photos\/[0-9a-f]+\.(?:large|medium)\.jpg/gu)) {
    const full = GEOLN + m[0].replaceAll(".medium.", ".large.");
    if (!rec.images.includes(full)) rec.images.push(full);
  }
  rec.images = [...new Set<string>(rec.images)].slice(0, 10);
  return rec;
}

/** All geoln Armenian projects. */
export async function scrapeGeoln(): Promise<Json[]> {
  const out: Json[] = [];
  for (const u of await geolnProjectUrls()) {
    const r = await geolnProject(u);
    if (r) out.push(r);
  }
  return out;
}

// ------------------------------------------------------------ construction.am
export const CAM = "https://www.construction.am";
export const YEREVAN_DISTRICTS = new Set([
  "Kentron", "Center", "Arabkir", "Ajapnyak", "Avan", "Davtashen", "Nor Nork", "Kanaker-Zeytun",
  "Nork-Marash", "Shengavit", "Malatia-Sebastia", "Erebuni", "Nubarashen",
]);

const ONE_OR_MORE_SPACE = new RegExp(`[${SP}]+`, "gu");

/** Label -> value from the construction.am project details table. */
export function camTable(page: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (const tr of page.matchAll(/<tr>(.*?)<\/tr>/gsu)) {
    const tds = [...tr[1]!.matchAll(/<td[^>]*>(.*?)<\/td>/gsu)].map((t) => stripTags(t[1]));
    if (tds.length >= 3 && tds[1]) rows.set(tds[1], pyStrip(tds[2]!.replace(ONE_OR_MORE_SPACE, " ")));
  }
  return rows;
}

/** Parse one construction.am new-development page. */
export async function camProject(url: string): Promise<Json | null> {
  const page = await fetch(url);
  if (!page) return null;
  const rec = blank("construction.am", url);
  let m = /<li class="active"><h3[^>]*>(.*?)<\/h3>/su.exec(page);
  const fullTitle = m ? stripTags(m[1]) : "";
  const parts = fullTitle.split(",").map(pyStrip);
  rec.district = parts[0];
  rec.title = parts[parts.length - 1];
  rec.address = parts.length > 1 ? parts.slice(1).join(", ") : "";
  rec.city = YEREVAN_DISTRICTS.has(rec.district) ? "Yerevan" : rec.district;
  m = /maps\/embed\/v1\/place\?[^"']*q=(-?[\p{Nd}.]+),(-?[\p{Nd}.]+)/u.exec(page);
  if (m) setCoords(rec, m[1], m[2]);
  const rows = camTable(page);
  const dev = new RegExp(String.raw`Developer</td>[${SP}]*<td[^>]*>[${SP}]*<a href="([^"]+)"[^>]*>(.*?)</a>`, "su").exec(page);
  rec.developer = dev ? stripTags(dev[2]) : (rows.get("Developer") ?? "");
  rec.developer_url = dev ? dev[1] : "";
  const comp = rows.get("Completion") ?? "";
  rec.completion = comp.replace(new RegExp(String.raw`[${SP}]*/[${SP}]*(Completed)`, "gu"), "") || null;
  rec.status = comp.includes("Completed") ? "completed" : comp ? "under construction" : null;
  rec.floors = rows.get("Floors Above Ground") ?? "";
  const purpose = (rows.get("Functional Purpose") ?? "").toLowerCase();
  rec.type =
    purpose.includes("commercial") && purpose.includes("resid") ? "mixed"
    : /commercial|office|business/u.test(purpose) ? "commercial"
    : purpose ? "residential"
    : null;
  const pm = new RegExp(String.raw`Price:[${SP}]*([^<]*)`, "u").exec(page);
  const rawPrice = pm ? stripTags(pm[1]) : "";
  if (rawPrice && !rawPrice.includes("No information")) {
    const cur = /\$|USD/u.test(rawPrice) ? "USD" : /AMD|֏|dram/iu.test(rawPrice) ? "AMD" : "";
    const nums = [...rawPrice.matchAll(new RegExp(String.raw`\p{Nd}[\p{Nd},${SP}.]*`, "gu"))];
    if (nums.length && cur) setPrice(rec, nums[0]![0], cur, rawPrice);
    else rec.price_currency_raw = rawPrice;
  }
  const body = /<div class="panel-body fontsize-16[^"]*"[^>]*>(.*?)<\/div>/su.exec(page);
  rec.description = body ? short(stripTags(body[1])) : "";
  const slug = url.replace(/\/+$/, "").split("/").pop()!;
  const imgs = [...page.matchAll(new RegExp(String.raw`(https://www\.construction\.am/images/apartmentimages/new/${escapeRe(slug)}/[^"?]+\.(?:jpe?g|png|webp))`, "gu"))].map((x) => x[1]!);
  rec.images = [...new Set(imgs)].filter((i) => !i.includes("_525x350")).slice(0, 10);
  const vids = [...page.matchAll(new RegExp(String.raw`(https?://(?:www\.)?(?:youtube\.com/(?:embed/|watch\?v=)|youtu\.be/)[\p{L}\p{N}_-]+)`, "gu"))].map((x) => x[1]!);
  rec.videos = [...new Set(vids)];
  return rec;
}

/** All projects linked from construction.am/apartments.php. */
export async function scrapeConstructionAm(): Promise<Json[]> {
  const listing = await fetch(CAM + "/apartments.php");
  const found = [...listing.matchAll(/href="(https:\/\/www\.construction\.am\/apartments-in-new-developments\/[^"]+\/)"/gu)].map((m) => m[1]!);
  const out: Json[] = [];
  for (const u of [...new Set(found)].sort(pyCompare)) {
    const r = await camProject(u);
    if (r) out.push(r);
  }
  return out;
}

// --------------------------------------------------------- yerevan.etagi.com
export const ETAGI = "https://yerevan.etagi.com";

/** The JSON value opened by the last '{' or '[' inside each `marker` occurrence. */
export function jsonObjectsAfter(page: string, marker: string): Json[] {
  const out: Json[] = [];
  let pos = 0;
  const opener = Math.max(marker.lastIndexOf("{"), marker.lastIndexOf("["));
  for (let i = page.indexOf(marker, pos); i !== -1; i = page.indexOf(marker, pos)) {
    try {
      const [obj, end] = rawDecode(page, i + opener);
      out.push(obj);
      pos = end;
    } catch {
      pos = i + marker.length;
    }
  }
  return out;
}

/** Etagi deadline code (year*4 + quarter) -> 'YYYY-Qn'. */
export function etagiDeadline(code: Json): string | null {
  const c = pyInt(code);
  if (c === null) return null;
  return c > 4000 ? `${Math.floor((c - 1) / 4)}-Q${((c - 1) % 4) + 1}` : null;
}

/** Enrich one etagi listing complex with its detail page (coords, description, photos). */
export async function etagiProject(item: Json): Promise<Json | null> {
  const cid = get(item, "newcomplex_id");
  const slug = or(get(item, "nntr"), "jk");
  const url = `${ETAGI}/en-us/zastr/jk/${pyStr(slug)}-${pyStr(cid)}/`;
  const page = await fetch(url);
  const rec = blank("etagi", url);
  const meta = or(get(item, "meta"), {});
  rec.title = or(get(item, "newcomplex_name"), dget(meta, "newcomplex", ""));
  rec.developer = pyStrip(or(get(item, "builder"), ""));
  const city = or(get(meta, "city"), "");
  rec.city = /Ереван|Երևան|վարչական շրջան/u.test(city) ? "Yerevan" : city;
  rec.district = or(get(meta, "district"), "");
  rec.address = or(get(meta, "street"), "");
  rec.completion = etagiDeadline(or(get(item, "min_deadline"), get(item, "max_deadline")));
  rec.status = "under construction";
  rec.type = "residential";
  setPrice(rec, get(item, "price_m2"), "USD", `from $${pyStr(get(item, "price_m2"))}/m² (etagi min price per m²)`);
  if (truthy(get(item, "main_photo"))) rec.images.push(item.main_photo);
  const gpsFound = page ? jsonObjectsAfter(page, '"newHouseGps":[')[0] : [];
  const gps: Json[] = Array.isArray(gpsFound) ? gpsFound : [];
  for (const g of gps) {
    setCoords(rec, get(g, "la"), get(g, "lo"));
    for (const p of or(get(g, "params"), [])) rec.floors = or(rec.floors, pyStr(or(get(p, "floors"), "")));
    if (rec.lat !== null) break;
  }
  const house = page ? (jsonObjectsAfter(page, '"newHouse":{')[0] ?? {}) : {};
  if (isDict(house)) {
    rec.description = short(dget(house, "description", ""));
    const ph = get(house, "phone");
    if (truthy(ph) && /\p{Nd}{5}/u.test(pyStr(ph))) rec.phones = [ph];
  }
  for (const photos of page ? jsonObjectsAfter(page, '"groupedNewcomplexMedia":{') : []) {
    for (const p of or(get(photos, "photos"), [])) {
      if (truthy(get(p, "fname")) && !rec.images.includes(p.fname)) rec.images.push(p.fname);
    }
    break;
  }
  rec.images = rec.images.slice(0, 10);
  return rec;
}

/** All complexes listed on yerevan.etagi.com/zastr (single SSR page). */
export async function scrapeEtagi(): Promise<Json[]> {
  const listing = await fetch(ETAGI + "/en-us/zastr/");
  const items = new Map<Json, Json>();
  for (const obj of jsonObjectsAfter(listing, '{"newcomplex_id":')) {
    if (isDict(obj) && obj.class === "newHouses") items.set(obj.newcomplex_id, obj);
  }
  const out: Json[] = [];
  for (const it of items.values()) {
    const r = await etagiProject(it);
    if (r) out.push(r);
  }
  return out;
}

// ------------------------------------------------------------------ dignisi.am
export const DIGNISI = "https://dignisi.am";

/** Parse a dignisi.am English project page (JSON-LD + header/stat list). */
export async function dignisiProject(url: string): Promise<Json | null> {
  const page = await fetch(url);
  if (!page) return null;
  const rec = blank("dignisi", url);
  rec.type = "residential";
  for (const b of ldJsonBlocks(page)) {
    if (b["@type"] === "ApartmentComplex") {
      rec.title = dget(b, "name", "");
      const geo = or(get(b, "geo"), {});
      const addr = or(get(b, "address"), {});
      setCoords(rec, get(geo, "latitude"), get(geo, "longitude"));
      rec.city = dget(addr, "addressLocality", "");
      rec.description = short(dget(b, "description", ""));
    }
  }
  if (rec.lat === null && pySlice(page, 0, 200000).includes("Dubai") && !page.includes("/new-buildings/yerevan")) return null;
  let m = new RegExp(String.raw`<h1[^>]*>.*?</h1>[${SP}]*<p[^>]*>(.*?)</p>`, "su").exec(page);
  if (m) {
    const loc = stripTags(m[1]).split("·").map(pyStrip);
    rec.address = loc[0] ?? "";
    rec.district = loc.length > 1 ? loc[1] : "";
  }
  const crumbs = [...page.matchAll(/href="\/en\/new-buildings\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?"[^>]*>([^<]+)<\/a><span aria-hidden/gu)];
  if (crumbs.length) {
    const [, citySlug, sub, name] = crumbs[crumbs.length - 1]!;
    rec.city = pyTitle(citySlug!.replaceAll("-", " "));
    rec.district = sub ? name : rec.district;
  }
  const h1 = pyFind(page, "<h1");
  const header = pySlice(page, h1, h1 + 6000);
  const status = new RegExp(String.raw`</svg>[${SP}]*(Under construction|Completed|Planned|Ready|Handed over)[${SP}]*</span>`, "u").exec(header);
  if (status) rec.status = ["Completed", "Ready", "Handed over"].includes(status[1]!) ? "completed" : status[1]!.toLowerCase();
  const pm = new RegExp(String.raw`>from(?:<!-- -->|[${SP}])*([\p{Nd},]+)(?:<!-- -->|[${SP}])*([֏$€])`, "u").exec(header);
  if (pm) setPrice(rec, pm[1], pm[2] === "֏" ? "AMD" : pm[2] === "$" ? "USD" : "", `from ${pm[1]} ${pm[2]}/m²`);
  const stats = new Map<string, string>();
  for (const x of page.matchAll(new RegExp(String.raw`<dt[^>]*>(.*?)</dt>[${SP}]*<dd[^>]*>(.*?)</dd>`, "gsu"))) stats.set(stripTags(x[1]), stripTags(x[2]));
  rec.completion = stats.get("Handover") || null;
  rec.floors = stats.get("Floors") ?? "";
  const imgs: string[] = [];
  for (const x of page.matchAll(/<img[^>]*?src="(https:\/\/nkar\.dignisi\.am\/[^"]+)"[^>]*?alt="([^"]*)"/gu)) {
    if (pyStrip(unescape(x[2]!)) === rec.title) imgs.push(x[1]!);
  }
  rec.images = [...new Set(imgs)].slice(0, 10);
  return rec;
}

/** All dignisi.am projects from its sitemap, dropping ones outside Armenia. */
export async function scrapeDignisi(): Promise<Json[]> {
  let sm = await fetch(DIGNISI + "/sitemap.xml");
  const children = [...sm.matchAll(new RegExp(String.raw`<sitemap>[${SP}]*<loc>([^<]+)</loc>`, "gu"))].map((m) => m[1]!);
  for (const child of children) sm += await fetch(child);
  const urls = [...new Set([...sm.matchAll(/<loc>(https:\/\/dignisi\.am\/en\/projects\/[^<]+)<\/loc>/gu)].map((m) => m[1]!))].sort(pyCompare);
  const out: Json[] = [];
  for (const u of urls) {
    const r = await dignisiProject(u);
    if (r && r.lat !== null) out.push(r);
  }
  return out;
}

// ------------------------------------------------------------------ ac-box.com
export const ACBOX = "https://ac-box.com";
export const ACBOX_CITIES: Record<string, string> = { "Ереван": "Yerevan", "Цахкадзор": "Tsaghkadzor", "Прошян": "Proshyan", "Зовуни": "Zovuni" };

/** Decode every `name: JSON.parse('...')` Alpine.js payload on the page. */
export function acboxJsonParseArgs(page: string): [string, Json][] {
  const out: [string, Json][] = [];
  for (const m of page.matchAll(new RegExp(String.raw`(${WORD}+): JSON\.parse\('((?:[^'\\]|\\[^\n])*)'\)`, "gu"))) {
    try {
      const jsStr = JSON.parse('"' + m[2]!.replaceAll('"', '\\"') + '"') as string;
      out.push([m[1]!, JSON.parse(jsStr)]);
    } catch {
      continue;
    }
  }
  return out;
}

/** Normalize one ac-box building payload. */
export function acboxRecord(b: Json): Json {
  const rec = blank("ac-box", dget(b, "url", ""));
  rec.title = dget(b, "title", "");
  rec.developer = or(get(b, "developer"), "");
  rec.website = rec.developer_url = or(get(b, "developer_website"), "");
  const city = or(get(b, "city"), "");
  rec.city = Object.hasOwn(ACBOX_CITIES, city) ? ACBOX_CITIES[city] : city;
  rec.district = or(get(b, "district"), "");
  rec.address = or(get(b, "address"), "");
  rec.completion = or(get(b, "completion"), null);
  rec.type = "residential";
  const emb: string = or(get(b, "map_embed_url"), "");
  const mm = /pt=(-?[\p{Nd}.]+)%2C(-?[\p{Nd}.]+)/u.exec(emb) ?? /ll=(-?[\p{Nd}.]+)%2C(-?[\p{Nd}.]+)/u.exec(emb);
  if (mm) setCoords(rec, mm[2], mm[1]);
  const raw: string = or(get(b, "price"), "");
  const pm = new RegExp(String.raw`([$֏€])[${SP}]*([\p{Nd}${SP} ]+)`, "u").exec(raw);
  if (pm) setPrice(rec, pm[2], pm[1] === "$" ? "USD" : pm[1] === "֏" ? "AMD" : "", raw);
  const wa: string = or(get(b, "developer_whatsapp_url"), "");
  const wm = /wa\.me\/(\p{Nd}+)/u.exec(wa);
  if (wm) {
    rec.phones = ["+" + wm[1]];
    rec.social.whatsapp = "https://wa.me/" + wm[1];
  }
  if (truthy(get(b, "developer_telegram_url"))) rec.social.telegram = b.developer_telegram_url;
  rec.images = or(get(b, "gallery"), []).map((g: string) => urljoin(ACBOX, g)).slice(0, 10);
  rec.videos = or(get(b, "videos"), []).filter((v: Json) => truthy(get(v, "url"))).map((v: Json) => String(v.url).split("?")[0]);
  rec.description = short(or(get(b, "description_text"), stripTags(or(get(b, "description_html"), ""))));
  return rec;
}

/** All ac-box catalogue buildings (every project page embeds the full catalogue). */
export async function scrapeAcbox(): Promise<Json[]> {
  const listing = await fetch(ACBOX + "/novostroyki");
  const found = [...listing.matchAll(/href="(https:\/\/ac-box\.com\/novostroyki\/(?!gorod\/)[a-z0-9-]+)"/gu)].map((m) => m[1]!);
  const buildings = new Map<string, Json>();
  for (const u of [...new Set(found)].sort(pyCompare)) {
    for (const [name, obj] of acboxJsonParseArgs(await fetch(u))) {
      if (isDict(obj) && truthy(obj.slug)) {
        const prev = buildings.get(obj.slug) ?? {};
        if (name === "initialBuilding" || !truthy(prev)) buildings.set(obj.slug, { ...prev, ...obj });
      }
    }
  }
  return [...buildings.values()].map(acboxRecord);
}

// ------------------------------------------------------------------ newcity.am
export const NEWCITY = "https://newcity.am";

/** New City developer projects; address/completion parsed from meta description. */
export async function scrapeNewcity(): Promise<Json[]> {
  const listing = await fetch(NEWCITY + "/en/projects");
  const found = [...listing.matchAll(/href="(https:\/\/newcity\.am\/en\/projects\/[a-z0-9-]+)"/gu)].map((m) => m[1]!);
  const out: Json[] = [];
  for (const u of [...new Set(found)].sort(pyCompare)) {
    const page = await fetch(u);
    const desc = /<meta name="description" content="([^"]*)"/u.exec(page);
    const d = desc ? unescape(desc[1]!) : "";
    const addr = /\(([^)]*\p{Nd}[^)]*)\)/u.exec(d);
    if (!addr) continue;
    const rec = blank("newcity.am", u);
    const name = new RegExp(String.raw`-[${SP}]*([^()\-]+?)[${SP}]*\(`, "u").exec(d);
    rec.title = name ? pyStrip(name[1]!) : pyTitle(u.slice(u.lastIndexOf("/") + 1).replaceAll("-", " "));
    [rec.developer, rec.developer_url, rec.website] = ["New City", NEWCITY, NEWCITY];
    [rec.city, rec.address, rec.type] = ["Yerevan", addr[1], "residential"];
    const c = new RegExp(String.raw`Completion:[${SP}]*([A-Za-z]+[${SP}]+\p{Nd}{4}|\p{Nd}{4})`, "u").exec(d);
    if (c) {
      rec.completion = c[1];
      rec.status = "under construction";
    }
    rec.description = short(d);
    rec.images = [...page.matchAll(/<meta property="og:image" content="([^"]+)"/gu)].map((x) => x[1]!).slice(0, 10);
    out.push(rec);
  }
  return out;
}

// ---------------------------------------------------------------------- main
export const SCRAPERS: Record<string, () => Promise<Json[]>> = {
  geoln: scrapeGeoln,
  "construction.am": scrapeConstructionAm,
  etagi: scrapeEtagi,
  dignisi: scrapeDignisi,
  "ac-box": scrapeAcbox,
  "newcity.am": scrapeNewcity,
};

for (const host of ["geoln.com", "www.construction.am", "yerevan.etagi.com", "dignisi.am", "ac-box.com", "newcity.am"]) INTERVALS[host] = DELAY;

/** Python's `re.I` also equates dotless `ı` with `i` (JS `iu` does not), so every `i` is widened by hand. */
export const TITLE_NOISE = new RegExp(
  "residential|residence|residance|complex|district|building|house|plaza|club|new|жк|жилой|комплекс|բնակելի|համալիր|թաղամաս|ռեզիդենս".replaceAll("i", "[iı]"),
  "giu",
);

/** Lower-cased title with generic words and punctuation removed (for fuzzy matching). */
export function normTitle(title: string): string {
  return title.toLowerCase().replace(TITLE_NOISE, "").replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Approximate metres between two records with coordinates (equirectangular). */
export function distanceM(a: Json, b: Json): number {
  const dy = (a.lat - b.lat) * 111_320;
  const dx = (a.lng - b.lng) * 111_320 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(dx, dy);
}

/** Number of populated fields; used to pick the survivor among duplicates. */
export function richness(r: Json): number {
  return Object.values(r).filter((v) => !(v === null || v === "" || (Array.isArray(v) && !v.length) || (isDict(v) && !Object.keys(v).length))).length;
}

/** Cross-source duplicate test: matching normalized title and within 300 m. */
export function sameProject(a: Json, b: Json): boolean {
  if (a.lat === null || b.lat === null || distanceM(a, b) > 300) return false;
  const ta = normTitle(a.title);
  const tb = normTitle(b.title);
  if (len(ta) < 4 || len(tb) < 4) return false;
  return ta === tb || tb.includes(ta) || ta.includes(tb);
}

/**
 * Keep locatable items, drop repeated URLs, and merge cross-source duplicates.
 *
 * The richest record of a duplicate group survives; the others' URLs are kept in `alt_source_urls`
 * so no provenance is lost.
 */
export function dedupe(records: Json[]): Json[] {
  const seen = new Set<string>();
  const uniq: Json[] = [];
  for (const r of records) {
    const key = r.source_url.replace(/\/+$/, "").toLowerCase();
    if (seen.has(key) || !(r.lat !== null || truthy(r.address))) continue;
    seen.add(key);
    uniq.push(r);
  }
  const rich = new Map(uniq.map((r) => [r, richness(r)]));
  uniq.sort((a, b) => rich.get(b)! - rich.get(a)!);
  const out: Json[] = [];
  for (const r of uniq) {
    const match = out.find((o) => o.source !== r.source && sameProject(o, r));
    if (match === undefined) {
      if (!("alt_source_urls" in r)) r.alt_source_urls = [];
      out.push(r);
    } else {
      match.alt_source_urls.push(r.source_url);
      for (const f of ["price_min_usd_m2", "price_min_amd_m2", "developer", "completion", "floors", "description"]) {
        if (!truthy(match[f]) && truthy(r[f])) match[f] = r[f];
      }
      if (!truthy(match.images)) match.images = r.images;
    }
  }
  return out;
}

/** Run the selected scrapers (all by default) and write `PATHS.out`. */
export async function main(selected: string[]): Promise<void> {
  let results: Json[] = [];
  const previous: Json[] = existsSync(PATHS.out) ? JSON.parse(readFileSync(PATHS.out, "utf8")) : [];
  for (const [name, fn] of Object.entries(SCRAPERS)) {
    if (selected.length && !selected.includes(name)) continue;
    console.error(`[${name}] scraping…`);
    let recs: Json[];
    try {
      recs = await fn();
    } catch (e) {
      console.error(`[${name}] FAILED: ${e instanceof Error ? `${e.name}(${JSON.stringify(e.message)})` : String(e)}`);
      continue;
    }
    console.error(`[${name}] ${recs.length} records`);
    if (!recs.length) {
      recs = previous.filter((r) => r.source === name);
      console.error(`[${name}] carried forward ${recs.length} records from the previous run`);
    }
    results.push(...recs);
  }
  results = dedupe(results);
  writeText(PATHS.out, pyDumps(results, { ensureAscii: false, indent: 1 }));
  console.error(`wrote ${results.length} records -> ${PATHS.out}`);
}

if (import.meta.main) await main(process.argv.slice(2));
