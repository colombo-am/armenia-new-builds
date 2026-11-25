/**
 * Scrape Armenian new-building projects from multi-developer catalogs.
 *
 * Sources:
 *   * myhome.am (Ameriabank)      — JSON API (buildings/filter_v2, buildings/{id}, apartments/filter, projects)
 *   * redgroup.am (RED Invest)    — JSON API (/api/projects?page=N, /api/projects/{id}); redinvest.am mirrors it
 *   * novostroiki-yerevan.com     — sitemap + per-project Markdown (.md) + JSON-LD on the HTML page
 *   * ar-go.am (ARGO Realty)      — /projects listing + server-rendered project pages
 *   * acba.am                     — "apartments from developers" page (Angular ng-state JSON)
 *   * evoca.am                    — partner construction companies accordion page
 *   * byblosbankarmenia.am        — partner developers cards
 *
 * Output: ./developer_projects_catalogs.json (list of records in the schema of .agent_schema.md),
 * rewritten after every source so partial results survive.
 * Cache directory: $CATALOG_CACHE or ./.cache_catalogs
 *
 * Usage: node scraper/catalog_projects.ts [source ...]
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleepFor } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { decodeHTML } from "entities";
import { loadOrdered, pyre } from "./eregister.ts";
import { HTTPError, writeText } from "./fetch.ts";
import { pyCompare, pyDumps, pyRound, today } from "./pycompat.ts";
import { pyStrip, truthy } from "./textutil.ts";

/** Loose JSON as the catalogs deliver it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Rec = Record<string, any>;
type Headers = Record<string, string>;
type Unit = [rooms: unknown, area: unknown, price: unknown, currency: string];

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
export const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT = join(HERE, "developer_projects_catalogs.json");
export const CACHE = process.env["CATALOG_CACHE"] ?? join(HERE, ".cache_catalogs");
export const DELAY = 0.6;
export const MAX_IMAGES = 12;
/** Locations that tests and parity runs point elsewhere (module exports can't be reassigned). */
export const paths = { cache: CACHE, out: OUT, delay: DELAY };
/** The transport behind `fetch`; tests replace `client.request`. Resolves to the body and lower-cased response headers. */
export const client = { request: send };

const W = String.raw`[\p{L}\p{N}_]`;
const B = `(?<!${W})`;
const E = `(?!${W})`;
const WB = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;
const ND = String.raw`\p{Nd}`;
const NOT_ND = String.raw`(?<!\p{Nd})`;
const rx = (pattern: string, flags = "u") => pyre(new RegExp(pattern, flags));

export const YEREVAN_DISTRICTS: [string, RegExp][] = [
  ["Nor Nork", rx(String.raw`nor[\s-]*nor[kq]|նոր\s*նորք|нор[\s-]*норк`)],
  ["Nork-Marash", rx(String.raw`nor[kq][\s-]*marash|նորք[\s-]*մարաշ|норк[\s-]*мараш`)],
  ["Malatia-Sebastia", rx(String.raw`malatia|sebastia|մալաթիա|սեբաստիա|малатия|себастия`)],
  ["Kanaker-Zeytun", rx(String.raw`[kq]ana[kq]er(?!avan)|zeytun|zeitun|քանաքեռ(?!ավան)|զեյթուն|канакер(?!аван)|зейтун`)],
  ["Ajapnyak", rx(String.raw`ajapnyak|աջափնյակ|аджапняк|silikyan|սիլիկյան`)],
  ["Arabkir", rx(String.raw`arabkir|արաբկիր|арабкир`)],
  ["Avan", rx(`${B}avan${E}|ավան|${B}аван${E}`)],
  ["Davtashen", rx(String.raw`davtashen|davitashen|դավթաշեն|давташен`)],
  ["Erebuni", rx(String.raw`erebuni|էրեբունի|эребуни`)],
  ["Kentron", rx(String.raw`kentron|center of yerevan|կենտրոն|кентрон|noragyugh|նորագյուղ`)],
  ["Nubarashen", rx(String.raw`nubarashen|նուբարաշեն|нубарашен`)],
  ["Shengavit", rx(String.raw`shengavit|շենգավիթ|шенгавит`)],
];
export const TOWNS: [string, RegExp][] = [
  ["Kanakeravan", rx(String.raw`kanakeravan|քանաքեռավան|канакераван`)], ["Dzoraghbyur", rx(String.raw`dzora[gk]h?byur|ձորաղբյուր|дзорагбюр`)],
  ["Arinj", rx(`${B}arinj${E}|առինջ|ариндж`)], ["Zovuni", rx(String.raw`zovuni|զովունի|зовуни`)], ["Mrgashen", rx(String.raw`mrgashen|մրգաշեն`)],
  ["Argavand", rx(String.raw`argavand|արգավանդ`)], ["Merdzavan", rx(String.raw`merdzavan|մերձավան`)], ["Ptghni", rx(String.raw`ptghni|պտղնի`)],
  ["Proshyan", rx(String.raw`proshyan|պռոշյան`)], ["Talin", rx(`${B}talin${E}|թալին`)], ["Aparan", rx(String.raw`aparan|ապարան`)],
  ["Nairi", rx(`${B}nairi (?:village|community)|նաիրի համայնք`)],
  ["Tsaghkadzor", rx(String.raw`tsa[gk]h?kadzor|ծաղկաձոր|цахкадзор`)], ["Dilijan", rx(String.raw`dilijan|դիլիջան|дилижан`)],
  ["Abovyan", rx(String.raw`abovyan(?! st| city house|ի \p{Nd})|աբովյան քաղաք|ք[․.]\s*աբովյան|абовян`)], ["Nor Hachn", rx(String.raw`nor\s*hachn|նոր\s*հաճն|нор\s*ачн`)],
  ["Yeghvard", rx(String.raw`yeghvard|եղվարդ|егвард`)], ["Ashtarak", rx(String.raw`ashtarak(?! str)|աշտարակ(?!ի)|аштарак`)],
  ["Gyumri", rx(String.raw`gyumri|գյումրի|гюмри`)], ["Vanadzor", rx(String.raw`vanadzor|վանաձոր|ванадзор`)],
  ["Jermuk", rx(String.raw`jermuk|ջերմուկ|джермук`)], ["Sevan", rx(`${B}sevan${E}|սևան|севан`)],
  ["Vagharshapat", rx(String.raw`vagharshapat|echmiadzin|վաղարշապատ|էջմիածին|эчмиадзин`)], ["Masis", rx(`${B}masis${E}|մասիս`)],
  ["Vedi", rx(`${B}vedi${E}|վեդի`)], ["Artashat", rx(String.raw`artashat|արտաշատ`)], ["Goris", rx(`${B}goris${E}|գորիս`)],
  ["Kapan", rx(`${B}kapan${E}|կապան`)], ["Hrazdan", rx(String.raw`hrazdan(?! gorge)|հրազդան քաղաք`)], ["Charentsavan", rx(String.raw`charentsavan|չարենցավան`)],
  ["Jrvezh", rx(String.raw`jrve[jz]h?|ջրվեժ|джрвеж`)],
];
export const YEREVAN_RE = rx(String.raw`yerevan(?!yan| highway| hwy)|երևան(?!յան)|երեւան(?!յան)|ереван(?!ское)`);
/** lat_min, lat_max, lng_min, lng_max */
export const YEREVAN_BBOX = [40.06, 40.25, 44.36, 44.62] as const;

// ----------------------------------------------------------------------------- Python-compat helpers
const isDict = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

/** `a or b or ...`: the first truthy value, else the last. */
function pyOr(...values: unknown[]): any {
  for (const v of values) if (truthy(v)) return v;
  return values[values.length - 1];
}

/** `str(value)` for JSON values (integral floats can't be told apart from ints, see `parseJson`). */
function pyStr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : JSON.stringify(v);
}

/** `s.strip(chars)`. */
function stripChars(s: string, chars: string): string {
  const cs = new Set(chars);
  const a = [...s];
  let i = 0;
  let j = a.length;
  while (i < j && cs.has(a[i]!)) i++;
  while (j > i && cs.has(a[j - 1]!)) j--;
  return a.slice(i, j).join("");
}

const cpLen = (s: string) => [...s].length;
const cpSlice = (s: string, from: number, to?: number) => [...s].slice(from, to).join("");

/** Decimal digits of any script as ASCII digits, so `int()` / `float()` of what `\d` matched work. */
function asciiDigits(s: string): string {
  if (/^[\x00-\x7f]*$/.test(s)) return s;
  return s.replace(/\p{Nd}/gu, (ch) => {
    const cp = ch.codePointAt(0)!;
    let start = cp;
    while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
    return String((cp - start) % 10);
  });
}
const pyInt = (s: string) => Number.parseInt(asciiDigits(s), 10);

class ValueError extends Error {
  override name = "ValueError";
}

/** `float(x)`: numbers, booleans and numeric strings; throws `ValueError`/`TypeError` like Python. */
function pyFloat(x: unknown): number {
  if (typeof x === "number") return x;
  if (typeof x === "boolean") return Number(x);
  if (typeof x !== "string") throw new TypeError(`float() argument must be a string or a real number, not '${x === null ? "NoneType" : typeof x}'`);
  const t = asciiDigits(pyStrip(x));
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) throw new ValueError(`could not convert string to float: '${x}'`);
  return Number(t);
}

/** `f"{x:,.0f}"` */
function commas0(x: unknown): string {
  if (typeof x !== "number") throw new TypeError("unsupported format string passed to str.__format__");
  const n = pyRound(x);
  return (n < 0 ? "-" : "") + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const dedupe_ = <T>(items: Iterable<T>): T[] => [...new Set(items)];

// JSON keys whose whole-number floats ("60.0") Python formats into text; JSON.parse would print them as "60".
const FLOAT_TEXT_KEYS = new Set(["minAreaOfApartments", "maxAreaOfApartments", "min_area", "max_area"]);

/** `json.loads`, keeping the ".0" of whole-number floats that end up inside description text. */
export function parseJson(text: string): any {
  const reviver = (key: string, value: unknown, ctx?: { source?: string }) =>
    typeof value === "number" && value !== 0 && Number.isInteger(value) && FLOAT_TEXT_KEYS.has(key) && /[.eE]/.test(ctx?.source ?? "") ? `${value}.0` : value;
  return JSON.parse(text, reviver as never);
}

const note = (msg: string) => process.stderr.write(msg + "\n");

// ----------------------------------------------------------------------------- fetching
/** Path of the cache file for a request key. */
export function _cacheFile(key: string, ext: string): string {
  const slug = stripChars(key.replace(/[^a-zA-Z0-9]+/g, "_"), "_").slice(0, 120);
  return join(paths.cache, `${slug}_${createHash("md5").update(key).digest("hex").slice(0, 8)}.${ext}`);
}

/** Cache key: the URL plus the sorted-key JSON of the POST body and of the extra headers. */
export function _cacheKey(url: string, data?: unknown, headers?: Headers): string {
  return url + (data !== undefined ? pyDumps(data, { sortKeys: true }) : "") + pyDumps(truthy(headers) ? headers : {}, { sortKeys: true });
}

async function send(url: string, options: { data?: unknown; headers: Headers }): Promise<{ text: string; headers: Headers }> {
  const body = options.data !== undefined ? pyDumps(options.data) : undefined;
  const res = await globalThis.fetch(url, {
    method: body ? "POST" : "GET",
    body,
    headers: options.headers,
    signal: AbortSignal.timeout(60_000),
    redirect: "follow",
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new HTTPError(url, res.status);
  }
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
  const headers: Headers = {};
  res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
  return { text, headers };
}

export interface FetchOptions {
  /** POST this JSON instead of GET. */
  data?: unknown;
  headers?: Headers;
  retries?: number;
}

/**
 * GET (or POST JSON when `data` is given) `url` with disk cache, delay and retry.
 *
 * Returns the body text and the lower-cased response headers ("" and {} on failure). Python's
 * `want_headers=False` form is `fetch`.
 */
export async function fetchWithHeaders(url: string, { data, headers, retries = 4 }: FetchOptions = {}): Promise<[string, Headers]> {
  mkdirSync(paths.cache, { recursive: true });
  const cf = _cacheFile(_cacheKey(url, data, headers), "cache");
  if (existsSync(cf) && statSync(cf).size > 2) {
    const blob = JSON.parse(readFileSync(cf, "utf8")) as { body: string; headers: Headers };
    return [blob.body, blob.headers];
  }
  const hdrs: Headers = {
    "User-Agent": UA,
    Accept: "text/html,application/xhtml+xml,application/json",
    "Accept-Language": "en-US,en;q=0.9,hy;q=0.8,ru;q=0.7",
    ...headers,
  };
  if (data !== undefined) hdrs["Content-Type"] = "application/json";
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      await sleepFor(paths.delay * 1000);
      const { text, headers: rh } = await client.request(url, { data, headers: hdrs });
      writeText(cf, pyDumps({ body: text, headers: rh }));
      return [text, rh];
    } catch (e) {
      const last = attempt === retries - 1;
      if (e instanceof HTTPError) {
        if ([403, 404, 410].includes(e.status) || last) {
          note(`  ! fetch failed ${url}: ${e.message}`);
          break;
        }
        await sleepFor((e.status === 429 ? 15 : 2) * 2 ** attempt * 1000);
      } else {
        if (last) {
          note(`  ! fetch failed ${url}: ${e instanceof Error ? e.message : e}`);
          break;
        }
        await sleepFor(2 ** attempt * 1000);
      }
    }
  }
  return ["", {}];
}

/** Body text of `url` ("" on failure); see `fetchWithHeaders`. */
export async function fetch(url: string, options: FetchOptions = {}): Promise<string> {
  return (await fetchWithHeaders(url, options))[0];
}

/** Fetch and decode JSON; returns null when the body is missing or not JSON. */
export async function fetchJson(url: string, options: FetchOptions = {}): Promise<any> {
  const text = await fetch(url, options);
  try {
    return text ? parseJson(text) : null;
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    note(`  ! bad JSON from ${url}`);
    return null;
  }
}

// ----------------------------------------------------------------------------- normalisation helpers
/** Return an empty record in the output schema. */
export function blank(source: string, url: string): Rec {
  return {
    source, source_url: url, title: "", developer: "", developer_url: "",
    city: "", district: "", address: "", lat: null, lng: null,
    price_min_usd_m2: null, price_min_amd_m2: null, price_currency_raw: "",
    completion: null, status: null, floors: "", type: null, phones: [],
    email: "", website: "", social: { facebook: "", instagram: "", youtube: "", telegram: "" },
    images: [], videos: [], description: "", apartments: [],
  };
}

/** HTML fragment -> collapsed plain text (block tags become newlines). */
export function stripTags(s: string | null | undefined): string {
  let t = (s || "").replace(new RegExp(`<(script|style|svg)${E}.*?</\\1>`, "gsu"), " ");
  t = t.replace(pyre(/<br\s*\/?>|<\/(p|li|div|h\p{Nd}|tr)>/gu), "\n");
  t = decodeHTML(t.replace(/<[^>]+>/gu, " ")).replaceAll("\xa0", " ");
  return pyStrip(t.replace(pyre(/\n\s*\n+/gu), "\n").replace(/[ \t\r\f\v]+/gu, " "));
}

/** Single-line text truncated at a word boundary to at most `n` chars. */
export function short(text: string | null | undefined, n = 700): string {
  const t = pyStrip((text || "").replace(pyre(/\s+/gu), " "));
  if (cpLen(t) <= n) return t;
  const head = cpSlice(t, 0, n - 1);
  const i = head.lastIndexOf(" ");
  return (i < 0 ? head : head.slice(0, i)) + "…";
}

/** Parse '1 185', '400,000', '560.000', '1500.5' to a number; null if not parseable. */
export function toNum(s: unknown): number | null {
  if (s === null || s === undefined) return null;
  if (typeof s === "number") return s;
  if (typeof s === "boolean") return Number(s);
  let t = asciiDigits(String(s)).replace(pyre(/[\s\xa0\u202f]/gu), "").replaceAll("․", ".");
  const m = /[0-9][0-9.,]*/u.exec(t);
  if (!m) return null;
  t = m[0].replace(/[.,]+$/u, "");
  t = /^[0-9]{1,3}(?:[.,][0-9]{3})+$/u.test(t) ? t.replace(/[.,]/gu, "") : t.replaceAll(",", "");
  const v = Number(t);
  return /^[0-9]+\.?[0-9]*$/.test(t) && Number.isFinite(v) ? v : null;
}

/** Validate a coordinate pair against Armenia's bounding box (swapping if reversed). */
export function cleanCoord(lat: unknown, lng: unknown): [number | null, number | null] {
  let a: number;
  let b: number;
  try {
    a = pyFloat(lat);
    b = pyFloat(lng);
  } catch (e) {
    if (e instanceof ValueError || e instanceof TypeError) return [null, null];
    throw e;
  }
  if (43.4 <= a && a <= 46.7 && 38.8 <= b && b <= 41.35) [a, b] = [b, a];
  if (38.8 <= a && a <= 41.35 && 43.4 <= b && b <= 46.7) return [pyRound(a, 7), pyRound(b, 7)];
  return [null, null];
}

const MONTHS = Object.fromEntries(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].map((m, i) => [m, i + 1])) as Record<string, number>;
const QUARTERS: Record<string, string> = {
  first: "I", "1st": "I", i: "I", second: "II", "2nd": "II", ii: "II",
  third: "III", "3rd": "III", iii: "III", fourth: "IV", "4th": "IV", iv: "IV",
};
const MONTH_ALT = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const COMPLETION_RES = [
  rx(`${NOT_ND}(20${ND}${ND})-(${ND}{1,2})(?!${ND})`),
  rx(`${NOT_ND}${ND}{1,2}[./](${ND}{1,2})[./](20${ND}${ND}|${ND}${ND})(?!${ND})`),
  rx(`${NOT_ND}(${ND}{1,2})\\s*[/.]\\s*(20${ND}${ND})(?!${ND})`),
  rx(`${B}(${MONTH_ALT})[a-z]*\\.?\\s*(?:of\\s*)?(20${ND}${ND})`),
  rx(`(20${ND}${ND})\\.?\\s*(${MONTH_ALT})[a-z]*`),
  rx(`${B}(first|second|third|fourth|1st|2nd|3rd|4th|iv|iii|ii|i)\\s+quarter\\s*(?:of\\s*)?(20${ND}${ND})`),
  rx(`${NOT_ND}(${ND}{1,2})/(${ND}${ND})(?!${ND})`),
  rx(`${NOT_ND}(20${ND}${ND})(?!${ND})`),
] as const;

/**
 * Normalise a free-text date to 'YYYY-MM', 'IV 2027' or 'YYYY'.
 *
 * @example normCompletion("2027-10-01") // "2027-10"; "05/12/2026թ." -> "2026-12"; "first quarter of 2029" -> "I 2029"
 */
export function normCompletion(text: unknown): string | null {
  if (!truthy(text)) return null;
  const t = pyStr(text).replaceAll("․", ".").toLowerCase();
  const [iso, dmy, my, monthFirst, yearFirst, quarter, short_, year] = COMPLETION_RES.map((r) => r.exec(t));
  const mm = (s: string) => String(pyInt(s)).padStart(2, "0");
  if (iso) return `${iso[1]}-${mm(iso[2]!)}`;
  if (dmy) {
    const y = dmy[2]!.length === 4 ? dmy[2]! : "20" + dmy[2]!;
    if (pyInt(dmy[1]!) >= 1 && pyInt(dmy[1]!) <= 12) return `${y}-${mm(dmy[1]!)}`;
  }
  if (my && pyInt(my[1]!) >= 1 && pyInt(my[1]!) <= 12) return `${my[2]}-${mm(my[1]!)}`;
  if (monthFirst) return `${monthFirst[2]}-${String(MONTHS[monthFirst[1]!]).padStart(2, "0")}`;
  if (yearFirst) return `${yearFirst[1]}-${String(MONTHS[yearFirst[2]!]).padStart(2, "0")}`;
  if (quarter) return `${QUARTERS[quarter[1]!]} ${quarter[2]}`;
  if (short_ && pyInt(short_[1]!) >= 1 && pyInt(short_[1]!) <= 12) return `20${short_[2]}-${mm(short_[1]!)}`;
  if (year) return year[1]!;
  return null;
}

/** True when a normalised completion value lies strictly before the current month. */
export function completionIsPast(c: string | null | undefined): boolean {
  if (!c) return false;
  const m = /(20\p{Nd}\p{Nd})(?:-(\p{Nd}\p{Nd}))?/u.exec(c);
  if (!m) return false;
  return `${m[1]}-${m[2] ?? "12"}` < today().slice(0, 7);
}

/** Infer (city, Yerevan district) from address-like text in English/Armenian/Russian. */
export function guessCityDistrict(...texts: (string | null | undefined)[]): [string, string] {
  const t = texts.filter((x) => x).join(" ").toLowerCase();
  const district = YEREVAN_DISTRICTS.find(([, r]) => r.test(t))?.[0] ?? "";
  if (YEREVAN_RE.test(t)) return ["Yerevan", district];
  const town = TOWNS.find(([, r]) => r.test(t))?.[0] ?? "";
  if (town) return [town, ""];
  return district ? ["Yerevan", district] : ["", ""];
}

/** Default an empty city to Yerevan when the coordinates fall inside the Yerevan bounding box. */
export function fillCity(rec: Rec): void {
  if (!rec["city"] && rec["lat"] !== null) {
    const [a, b, c, d] = YEREVAN_BBOX;
    if (a <= rec["lat"] && rec["lat"] <= b && c <= rec["lng"] && rec["lng"] <= d) rec["city"] = "Yerevan";
  }
}

/** Smallest plausible per-m² amount in a raw price text ('1,2 մասնաշենք 700,000.00 - 880,000' -> 700000). */
export function pricePerM2(text: string | null | undefined): number | null {
  const t = (text || "").replaceAll("․", ".");
  const found = t.matchAll(/(?<![\p{Nd},.])\p{Nd}{1,3}(?:[., ]\p{Nd}{3})+(?:\.\p{Nd}{1,2})?|(?<![\p{Nd},.])\p{Nd}{3,}(?:\.\p{Nd}{1,2})?/gu);
  const nums = [...found].map((m) => toNum(m[0])).filter((n): n is number => !!n && n >= 100);
  return nums.length ? Math.min(...nums) : null;
}

/** Drop implausible per-m² prices; move AMD values that are clearly USD-sized into USD. */
export function sanePrice(amd: number | null, usd: number | null): [number | null, number | null] {
  if (amd !== null && 150 <= amd && amd <= 20000 && usd === null) [amd, usd] = [null, amd];
  if (amd !== null && !(50000 <= amd && amd <= 10000000)) amd = null;
  if (usd !== null && !(150 <= usd && usd <= 20000)) usd = null;
  return [amd, usd];
}

/** Distribute URLs into `rec.social` / `rec.videos` / `rec.website`. */
export function splitSocial(urls: string[], rec: Rec): void {
  for (const u of urls) {
    const lu = u.toLowerCase();
    const net = (["facebook", "instagram", "telegram"] as const).find((n) => lu.includes(n) || (n === "telegram" && lu.includes("t.me/")));
    if (net) rec["social"][net] = rec["social"][net] || u;
    else if (lu.includes("youtube") || lu.includes("youtu.be")) rec["social"]["youtube"] = rec["social"]["youtube"] || u;
    else if (!rec["website"]) rec["website"] = u;
  }
}

/** Extract Armenian phone numbers from text, normalised to '+374 XX XXXXXX'. */
export function phonesFrom(text: string | null | undefined): string[] {
  const out: string[] = [];
  const re = pyre(new RegExp(String.raw`(?:\+?\s*374|${B}0)[\s\-()]*(\p{Nd}{2})[\s\-()]*(\p{Nd}{2,3})[\s\-]*(\p{Nd}{2,3})[\s\-]*(\p{Nd}{0,3})`, "gu"));
  for (const m of (text || "").matchAll(re)) {
    const digits = m.slice(1).join("");
    if ([...digits].length === 8) {
      const p = `+374 ${cpSlice(digits, 0, 2)} ${cpSlice(digits, 2)}`;
      if (!out.includes(p)) out.push(p);
    }
  }
  return out;
}

/** Group (rooms, area, price, currency) tuples by room count into schema `apartments` rows. */
export function apartmentsSummary(units: Unit[]): Rec[] {
  const groups = new Map<string, { rooms: string; cur: string; vals: [any, any][] }>();
  for (const [rooms, area, price, cur] of units) {
    if (!truthy(area)) continue;
    const r = rooms !== null && rooms !== undefined && rooms !== "" ? pyStr(rooms) : "";
    const k = `${r}\u0000${cur}`;
    if (!groups.has(k)) groups.set(k, { rooms: r, cur, vals: [] });
    groups.get(k)!.vals.push([area, price]);
  }
  const sorted = [...groups.values()].sort((a, b) => pyCompare(a.rooms, b.rooms) || pyCompare(a.cur, b.cur));
  return sorted.map(({ rooms, cur, vals }) => {
    const prices = vals.map(([, p]) => p).filter(truthy);
    return {
      rooms, area_min: Math.min(...vals.map(([a]) => a)), area_max: Math.max(...vals.map(([a]) => a)),
      price_from: prices.length ? Math.min(...prices) : null, currency: cur,
    };
  });
}

// ----------------------------------------------------------------------------- myhome.am
export const MYHOME_API = "https://myhome.am/API/v1";

/** Pick the English (fallback Russian/Armenian) value of a myhome i18n dict. */
export function _en(d: any): string {
  if (!isDict(d)) return pyOr(d, "");
  return pyStrip(String(pyOr(d["eng"], d["rus"], d["arm"], "")));
}

/** Fetch every available apartment of a myhome building and summarise by rooms. */
export async function myhomeApartments(buildingId: number): Promise<Rec[]> {
  const units: Unit[] = [];
  let page = 1;
  while (page <= 20) {
    const [text, hdr] = await fetchWithHeaders(`${MYHOME_API}/apartments/filter`, { data: { buildingId, pageNumber: page, pageSize: 100 } });
    let items: Rec[];
    try {
      const parsed = parseJson(text);
      if (!isDict(parsed)) break;
      items = pyOr(parsed["apartments"], []);
    } catch (e) {
      if (e instanceof SyntaxError) break;
      throw e;
    }
    for (const a of items) {
      const rooms = a["isStudio"] ? "studio" : a["isFreePlaning"] || !a["roomsCount"] ? "free layout" : a["roomsCount"];
      units.push([rooms, a["area"], a["minApartmentPrice"], "AMD"]);
    }
    let hasNext: unknown;
    try {
      hasNext = JSON.parse(hdr["x-pagination"] ?? "{}")["HasNext"];
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      hasNext = false;
    }
    if (!truthy(hasNext)) break;
    page += 1;
  }
  return apartmentsSummary(units);
}

/** Return (address, city, district) strings from a myhome address object. */
export function myhomeAddress(addr: Rec): [string, string, string] {
  const street = _en(addr["street"]);
  const num = pyOr(addr["buildingNumber"], "");
  const cityRaw = addr["city"];
  const city = pyOr(_en(cityRaw), isDict(cityRaw) ? _en(pyOr(cityRaw, {})["name"]) : "");
  const district = _en(addr["district"]);
  const region = _en(addr["region"]);
  const parts = [pyStrip(`${street} ${pyStr(num)}`), district, city, region].filter((p) => p);
  return [parts.join(", "), city, district];
}

/** Convert a myhome building detail JSON (plus its filter_v2 `listing` item) into a schema record. */
export function myhomeBuilding(b: Rec, listing: Rec): Rec {
  const rec = blank("myhome.am", `https://myhome.am/en/building/${pyStr(b["id"])}`);
  const addr: Rec = pyOr(b["address"], {});
  [rec["address"], rec["city"], rec["district"]] = myhomeAddress(addr);
  const builder: Rec = pyOr(b["builder"], {});
  const name = _en(b["name"]) || _en(listing["name"]);
  rec["title"] = name || rec["address"];
  rec["developer"] = _en(builder["builderBrandName"]);
  rec["developer_url"] = pyOr(builder["builderWebSite"], "");
  [rec["lat"], rec["lng"]] = cleanCoord(pyOr(b["latitude"], addr["lat"]), pyOr(b["longitude"], addr["lng"]));
  const price = b["areaPriceStartingAt"];
  rec["price_min_amd_m2"] = pyOr(price, null);
  if (truthy(price)) rec["price_currency_raw"] = `from ${commas0(price)} AMD/m²; apartment from ${commas0(pyOr(b["apartmentPriceStartingAt"], 0))} AMD`;
  rec["completion"] = normCompletion(pyOr(b["exploitationDate"], b["completionDate"]));
  rec["status"] = b["isBuilt"] ? "completed" : "under construction";
  rec["floors"] = pyStr(pyOr(b["floorsCount"], ""));
  rec["type"] = "residential";
  rec["phones"] = phonesFrom([builder["builderMobilePhoneNumber"], builder["builderPhoneNumber"]].filter(truthy).join(" "));
  rec["email"] = pyOr(builder["builderEmail"], "");
  rec["website"] = pyOr(builder["builderWebSite"], "");
  rec["images"] = dedupe_([b["mainImage"], ...pyOr(b["images"], [])].filter((u) => u)).slice(0, MAX_IMAGES);
  const extra = [
    truthy(b["apartmentsCount"]) ? `${pyStr(b["apartmentsCount"])} apartments (${pyStr(b["availableForSale"])} for sale)` : "",
    truthy(b["minAreaOfApartments"]) ? `areas ${pyStr(b["minAreaOfApartments"])}-${pyStr(b["maxAreaOfApartments"])} m²` : "",
    truthy(b["typeOfWall"]) ? `wall type: ${_en(b["typeOfWall"])}` : "",
    `exploitation ${pyStr(b["exploitationDate"])}, completion ${pyStr(b["completionDate"])}`,
    b["isTownHouse"] ? "townhouse" : "",
  ];
  rec["description"] = short(extra.filter((x) => x).join("; ") + ". " + stripTags(_en(b["description"])));
  return rec;
}

/** Convert a myhome project (complex) detail JSON into a schema record. */
export function myhomeProject(p: Rec): Rec {
  const rec = blank("myhome.am", `https://myhome.am/en/project/${pyStr(p["id"])}`);
  const addr: Rec = pyOr(p["address"], {});
  [rec["address"], rec["city"], rec["district"]] = myhomeAddress(addr);
  const builder: Rec = pyOr(p["builder"], {});
  rec["title"] = _en(p["projectName"]);
  rec["developer"] = _en(builder["builderBrandName"]);
  rec["developer_url"] = rec["website"] = pyOr(builder["builderWebSite"], "");
  [rec["lat"], rec["lng"]] = cleanCoord(addr["lat"], addr["lng"]);
  if (truthy(p["areaPriceStartingAt"])) {
    rec["price_min_amd_m2"] = p["areaPriceStartingAt"];
    rec["price_currency_raw"] = `from ${commas0(p["areaPriceStartingAt"])} AMD/m²`;
  }
  rec["completion"] = normCompletion(p["exploitationDate"]);
  rec["status"] = "under construction";
  rec["type"] = "residential";
  rec["phones"] = phonesFrom([builder["builderMobilePhoneNumber"], builder["builderPhoneNumber"]].filter(truthy).join(" "));
  rec["email"] = pyOr(builder["builderEmail"], "");
  rec["images"] = dedupe_([p["mainImage"], ...pyOr(p["images"], [])].filter((u) => u)).slice(0, MAX_IMAGES);
  rec["description"] = short(stripTags(_en(p["description"])));
  return rec;
}

/** All buildings from myhome.am filter_v2 plus projects whose buildings are not listed. */
export async function scrapeMyhome(): Promise<Rec[]> {
  const text = await fetch(`${MYHOME_API}/buildings/filter_v2`, { data: { pageNumber: 1, pageSize: 500 } });
  let items: Rec[];
  try {
    const parsed = parseJson(text);
    if (!isDict(parsed) || !("items" in parsed)) throw new SyntaxError("no items");
    items = parsed["items"];
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    note("  ! myhome filter_v2 failed");
    return [];
  }
  const out: Rec[] = [];
  const ids = new Set<unknown>();
  for (const it of items) {
    const det = await fetchJson(`${MYHOME_API}/buildings/${pyStr(it["id"])}`, { headers: { Accept: "application/json" } });
    if (!truthy(det)) continue;
    ids.add(it["id"]);
    const rec = myhomeBuilding(det, it);
    rec["apartments"] = await myhomeApartments(it["id"]);
    out.push(rec);
  }
  const projects: Rec = pyOr(await fetchJson(`${MYHOME_API}/projects/filter`, { data: { pageNumber: 1, pageSize: 100 } }), {});
  for (const pr of pyOr(projects["items"], []) as Rec[]) {
    const det = await fetchJson(`${MYHOME_API}/projects/${pyStr(pr["id"])}`);
    if (truthy(det) && !(pyOr(det["buildings"], []) as Rec[]).some((b) => ids.has(b["id"]))) out.push(myhomeProject(det));
  }
  return out;
}

// ----------------------------------------------------------------------------- redgroup.am
export const RED = "https://redgroup.am";
const RED_SEPARATORS = rx(
  String.raw`\s+(?:Design(?:er| company)|Architectural Company|Construction Company|Contractor|Partner banks?|` +
    String.raw`Builder|Main partner|Start|Construction start|The construction|Exclusive)${E}\s*[:—\-–]?`, "iu");

/** Find the developer company in RED 'videoDescList' bullet lines. */
export function redDeveloper(lines: string[]): string {
  // "u055d" is a literal in the Python source (a mangled escape for the Armenian emphasis mark); kept for parity.
  const text = lines.join("\n").replaceAll("u055d", ": ");
  for (const pref of [String.raw`developer(?: of the complex is| company)?`, "builder", "construction company", "constructor"]) {
    const re = pyre(new RegExp(`${B}${pref}${E}\\s*(?:u055d)?\\s*[:\\-—–՝]?\\s*([^\\n]+)`, "giu"));
    for (const m of text.matchAll(re)) {
      if (/design|development management/iu.test(text.slice(Math.max(0, m.index - 25), m.index))) continue;
      let v = m[1]!.split(RED_SEPARATORS)[0]!;
      v = stripChars(stripChars(v, " .;").replace(pyre(/^(?:company|of the complex is)\s*[:—\-–]?\s*/iu), ""), " .;");
      if (v && !/^(?:management|is carried)/iu.test(v)) return v;
    }
  }
  return "";
}

/** Completion date from RED bullet lines (end/completion keywords). */
export function redCompletion(lines: string[]): string | null {
  for (const ln of lines) {
    if (/end|complet/iu.test(ln)) {
      const seg = ln.split(/end date|end of (?:the )?construction|completion(?: of construction| date)?|construction completion/iu);
      const c = normCompletion(seg.length > 1 ? seg[seg.length - 1] : ln);
      if (c) return c;
    }
  }
  return null;
}

/** Human project name: prefer the address's leading segment when short_name is a slug/teaser. */
export function redTitle(p: Rec): string {
  const name = pyStrip(String(pyOr(p["short_name"], p["title"], "")));
  const first = stripChars(String(pyOr(p["address"], "")).split(",")[0]!, " «»");
  const slug = (s: string) => /^[a-z0-9_-]+$/u.test(s);
  const slugLike = slug(name) && name.includes("-");
  if (slugLike || /\s-\s|-\s/u.test(name) || (first.toLowerCase().startsWith(cpSlice(name.toLowerCase(), 0, 6)) && cpLen(first) > cpLen(name) && cpLen(first) < 70)) {
    return first && !slug(first) ? first : name;
  }
  return name;
}

/** Convert a RED project detail JSON into a schema record. */
export function redRecord(d: Rec): Rec {
  const p: Rec = d["project"];
  const rec = blank("redgroup.am", `${RED}/projects/${pyStr(p["slug"])}`);
  const content: Rec = pyOr(pyOr(p["content"], [{}])[0], {});
  const lines = String(pyOr(content["videoDescList"], ""))
    .split(pyre(/<\/li>|<br\s*\/?>|<\/p>/u))
    .map(stripTags)
    .filter((x) => x);
  rec["title"] = redTitle(p);
  rec["developer"] = redDeveloper(lines);
  const addr = String(pyOr(p["address"], ""));
  rec["address"] = /^[a-z0-9_-]+$/u.test(addr) ? rec["title"] : addr;
  [rec["city"], rec["district"]] = guessCityDistrict(rec["address"]);
  if (truthy(p["coordinates"])) {
    const parts = pyStrip(String(p["coordinates"])).split(pyre(/[,\s]+/u));
    if (parts.length >= 2) [rec["lat"], rec["lng"]] = cleanCoord(parts[0], parts[1]);
  }
  rec["completion"] = redCompletion(lines);
  fillCity(rec);
  const year = pyInt(today().slice(0, 4));
  if (completionIsPast(rec["completion"]) || (p["status"] === "sold" && !rec["completion"])) {
    rec["status"] = "completed";
  } else if (lines.some((ln) => /start/iu.test(ln) && /planned|scheduled/iu.test(ln) && pyInt(ln.match(/20\p{Nd}\p{Nd}/u)?.[0] ?? "0") >= year)) {
    rec["status"] = "planned";
  } else {
    rec["status"] = "under construction";
  }
  const products: Rec[] = pyOr(d["products"], []);
  const floors = (pyOr(d["floors"], []) as unknown[]).filter((f): f is number => typeof f === "number" && Number.isInteger(f) && 0 < f && f <= 60);
  rec["floors"] = floors.length ? String(Math.max(...floors)) : "";
  const ptypes = new Set(products.map((x) => x["property_type_id"]));
  rec["type"] = ptypes.size === 1 && ptypes.has(3) ? "commercial" : ptypes.has(3) ? "mixed" : "residential";
  if (/novotel|tsakhkadzor|tsaghkadzor/iu.test(rec["title"] + rec["address"])) rec["type"] = "resort";
  const curMap = new Map<unknown, string>([[1, "AMD"], [2, "USD"], [3, "EUR"], [4, "RUB"]]);
  const units: Unit[] = products
    .filter((x) => !["sold", "reserved", "booked", "sold_out"].includes(pyStr(pyOr(x["status"], "")).toLowerCase()))
    .map((x) => [
      x["rooms"], x["area"], x["price"],
      x["currency_id"] === 1 && pyOr(x["price"], 0) < 1000000 ? "USD" : (curMap.get(x["currency_id"]) ?? ""),
    ]);
  const perM2 = new Map<string, number[]>();
  for (const [, area, price, cur] of units) {
    if (truthy(area) && truthy(price)) perM2.set(cur, [...(perM2.get(cur) ?? []), (price as number) / (area as number)]);
  }
  const amd = perM2.get("AMD");
  const usd = perM2.get("USD");
  [rec["price_min_amd_m2"], rec["price_min_usd_m2"]] = sanePrice(amd?.length ? pyRound(Math.min(...amd)) : null, usd?.length ? pyRound(Math.min(...usd)) : null);
  if (perM2.size) {
    rec["price_currency_raw"] = [...perM2].map(([c, v]) => `from ${commas0(Math.min(...v))} ${c}/m² (computed from ${v.length} listed units of ${pyStr(d["all_products_count"])})`).join("; ");
  }
  rec["apartments"] = apartmentsSummary(units.filter((u) => truthy(u[0])));
  rec["phones"] = phonesFrom(pyOr(p["phone"], "") + " " + lines.join(" "));
  rec["website"] = rec["source_url"];
  if (truthy(p["telegram_link"])) rec["social"]["telegram"] = p["telegram_link"];
  const imgs = [p["image"], ...(pyOr(d["files"], []) as Rec[]).map((f) => f["url"])];
  rec["images"] = dedupe_(imgs.filter((u) => u && u.startsWith("http"))).slice(0, MAX_IMAGES);
  const desc = stripTags(pyOr(content["description"], ""));
  const area = truthy(d["min_area"]) ? `Apartments ${pyStr(d["min_area"])}-${pyStr(d["max_area"])} m², ${pyStr(d["min_rooms"])}-${pyStr(d["max_rooms"])} rooms. ` : "";
  rec["description"] = short(area + lines.join(" ") + " " + desc);
  return rec;
}

/** All RED Invest Group projects via its paginated JSON API (English). */
export async function scrapeRedgroup(): Promise<Rec[]> {
  const ids: unknown[] = [];
  let page = 1;
  let last = 1;
  while (page <= last && page <= 50) {
    const d = await fetchJson(`${RED}/api/projects?page=${page}`, { headers: { Accept: "application/json" } });
    if (!truthy(d)) break;
    ids.push(...(pyOr(d["data"], []) as Rec[]).map((x) => x["id"]));
    last = pyOr(pyOr(d["meta"], {})["last_page"], 1);
    page += 1;
  }
  const out: Rec[] = [];
  for (const pid of dedupe_(ids)) {
    const d = await fetchJson(`${RED}/api/projects/${pyStr(pid)}`, { headers: { Accept: "application/json", "Accept-Language": "en" } });
    if (truthy(d) && truthy(d["project"])) out.push(redRecord(d));
  }
  return out;
}

// ----------------------------------------------------------------------------- novostroiki-yerevan.com
export const NOVO = "https://novostroiki-yerevan.com";
export const NOVO_STATUS: [string, string][] = [
  ["under construction", "under construction"], ["completed", "completed"], ["built", "completed"],
  ["commissioned", "completed"], ["planned", "planned"], ["project", "planned"],
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Value of a '- Label: value' bullet in novostroiki Markdown (links flattened). */
export function mdField(md: string, label: string): string {
  const m = pyre(new RegExp(`^- ${escapeRe(label)}:\\s*([^\\n]+)$`, "mu")).exec(md);
  return m ? pyStrip(m[1]!.replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")) : "";
}

/** Build a record from a novostroiki project page (.md + JSON-LD). */
export async function novoRecord(url: string): Promise<Rec | null> {
  const md = await fetch(url.replace(/\/+$/, "") + ".md");
  if (!md.startsWith("#")) return null;
  const page = await fetch(url);
  const rec = blank("novostroiki-yerevan.com", url);
  rec["title"] = pyStrip(md.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u)[0]!.replace(/^[# ]+/u, ""));
  rec["address"] = mdField(md, "Address");
  rec["district"] = mdField(md, "District");
  rec["city"] = "Yerevan";
  rec["developer"] = mdField(md, "Developer");
  const status = mdField(md, "Status").toLowerCase();
  rec["status"] = NOVO_STATUS.find(([k]) => status.includes(k))?.[1] ?? null;
  const t = mdField(md, "Type").toLowerCase();
  rec["type"] = t.includes("multifunction") ? "mixed" : t.includes("commercial") || t.includes("business") ? "commercial" : t ? "residential" : null;
  const ppm = mdField(md, "Price per m²");
  rec["price_currency_raw"] = [ppm, mdField(md, "Price")].filter((x) => x).join("; ");
  if (ppm.includes("$")) rec["price_min_usd_m2"] = toNum(ppm);
  else if (ppm && /֏|amd|dram/iu.test(ppm)) rec["price_min_amd_m2"] = toNum(ppm);
  rec["completion"] = normCompletion(mdField(md, "Completion"));
  if (rec["status"] === null && completionIsPast(rec["completion"])) rec["status"] = "completed";
  rec["floors"] = mdField(md, "Floors");
  const c = pyre(/Coordinates:\s*([\p{Nd}.]+),\s*([\p{Nd}.]+)/u).exec(md);
  if (c) [rec["lat"], rec["lng"]] = cleanCoord(c[1], c[2]);
  rec["images"] = dedupe_([...md.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)]+)\)/gu)].map((m) => m[1]!)).slice(0, MAX_IMAGES);
  for (const [, block] of page.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gsu)) {
    let ld: any;
    try {
      ld = parseJson(block!);
    } catch (e) {
      if (e instanceof SyntaxError) continue;
      throw e;
    }
    if (!isDict(ld)) throw new TypeError(`'${Array.isArray(ld) ? "list" : typeof ld}' object has no attribute 'get'`);
    if (ld["@type"] === "Product") {
      splitSocial((pyOr(ld["sameAs"], []) as string[]).filter((u) => !u.includes("novostroiki-yerevan")), rec);
      if (truthy(ld["image"]) && !rec["images"].length) rec["images"] = [ld["image"]];
      const geo: Rec = pyOr(ld["geo"], {});
      if (rec["lat"] === null && truthy(geo)) [rec["lat"], rec["lng"]] = cleanCoord(geo["latitude"], geo["longitude"]);
    }
  }
  const area = mdField(md, "Area");
  const rating = mdField(md, "Rating");
  rec["description"] = short(
    `${mdField(md, "Type")}; ${mdField(md, "Status")}; area ${area}; price ${mdField(md, "Price")}; livability rating ${rating}`.replaceAll("(How the rating is calculated)", ""));
  return rec;
}

/** All project pages listed in novostroiki-yerevan.com sitemap (English). */
export async function scrapeNovostroiki(): Promise<Rec[]> {
  const sm = await fetch(`${NOVO}/sitemap-0.xml`);
  const urls = dedupe_([...sm.matchAll(new RegExp(`<loc>(${escapeRe(NOVO)}/en/p/[^<]+/)</loc>`, "gu"))].map((m) => m[1]!)).sort(pyCompare);
  const out: Rec[] = [];
  for (const u of urls) {
    const rec = await novoRecord(u);
    if (rec) out.push(rec);
  }
  return out;
}

// ----------------------------------------------------------------------------- ar-go.am
export const ARGO = "https://ar-go.am";
export const ARGO_STATUS: [string, string][] = [
  ["կառուցման փուլում", "under construction"], ["շինարարության փուլում", "under construction"],
  ["ավարտված", "completed"], ["շահագործման հանձնված", "completed"], ["պատրաստ", "completed"],
  ["նախագծային", "planned"], ["մեկնարկ", "planned"], ["սպասվում է", "planned"], ["վաճառված", "sold"],
];

/** Map of <h6>label</h6><p>value</p> overview elements on an ARGO project page. */
export function argoOverview(page: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of page.matchAll(pyre(/<h6 class="mb-0">(.*?)<\/h6>\s*<p class="text mb-0 fz15">(.*?)<\/p>/gsu))) out.set(stripTags(m[1]), stripTags(m[2]));
  return out;
}

/** Apartment rows from the first page of the ARGO units table. */
export function argoUnits(page: string): Unit[] {
  const units: Unit[] = [];
  for (const [, row] of page.matchAll(/<tr[^>]*>(.*?)<\/tr>/gsu)) {
    const cells = [...row!.matchAll(/<td[^>]*>(.*?)<\/td>/gsu)].map((c) => stripTags(c[1]));
    const kind = cells.find((c) => c.includes("սենյակ")) ?? "";
    if (cells.length >= 4 && kind) {
      const rooms = kind.replace(/\P{Nd}/gu, "") + (kind.includes("+") ? "+" : "");
      units.push([rooms, toNum(cells[cells.length - 3]), toNum(cells[cells.length - 1]), "AMD"]);
    }
  }
  return units;
}

/** Build a record from a server-rendered ar-go.am project page (Armenian). */
export async function argoRecord(url: string): Promise<Rec | null> {
  const page = await fetch(url);
  const m = /<h2 class="sp-lg-title">(.*?)<\/h2>/su.exec(page);
  if (!m) return null;
  const rec = blank("ar-go.am", url);
  rec["title"] = stripTags(m[1]);
  const a = /<p class="text fz15 mb-0 pr10 bdrrn-sm">(.*?)<\/p>/su.exec(page);
  if (a) rec["address"] = stripTags(a[1]);
  [rec["city"], rec["district"]] = guessCityDistrict(rec["address"]);
  const labels = [...page.matchAll(/<i class="fas fa-circle fz10 pe-2"><\/i>(.*?)<\/a>/gsu)].map((x) => stripTags(x[1]).toLowerCase());
  rec["status"] = labels.flatMap((lab) => ARGO_STATUS.filter(([k]) => lab.includes(k)).map(([, v]) => v))[0] ?? null;
  if (rec["status"] === null && labels.length) note(`  ? ar-go unknown status [${labels.map((l) => `'${l}'`).join(", ")}] ${url}`);
  const ov = argoOverview(page);
  const art = pyre(/<div class="text mb10 paragraph overflow-hidden article">(.*?)<\/div>\s*<\/div>/su).exec(page);
  const body = art ? stripTags(art[1]) : "";
  rec["developer"] = ov.get("Կառուցապատող") ?? "";
  const dm = pyre(/Կառուցապատող(?: ընկերություն)?\s*[՝:`]\s*([^\n]+)/u).exec(body);
  if (!rec["developer"] && dm) rec["developer"] = pyStrip(dm[1]!);
  rec["completion"] = normCompletion(ov.get("Աշխատանքների ավարտ"));
  if (rec["status"] === "sold") rec["status"] = rec["completion"] && !completionIsPast(rec["completion"]) ? "under construction" : "completed";
  if (rec["status"] === null && completionIsPast(rec["completion"])) rec["status"] = "completed";
  const pr = pyre(/<h3 class="price mb-0">(.*?)<\/h3>\s*<p class="text space fz15">(.*?)<\/p>/su).exec(page);
  if (pr) {
    const raw = stripTags(pr[1]) + " " + stripTags(pr[2]);
    rec["price_currency_raw"] = raw;
    if (raw.includes("ք/մ") && raw.includes("դրամ")) rec["price_min_amd_m2"] = toNum(raw);
    else if (raw.includes("ք/մ") && (raw.includes("$") || raw.toLowerCase().includes("usd"))) rec["price_min_usd_m2"] = toNum(raw);
    [rec["price_min_amd_m2"], rec["price_min_usd_m2"]] = sanePrice(rec["price_min_amd_m2"], rec["price_min_usd_m2"]);
  }
  const poi = /poi%5Bpoint%5D=([\p{Nd}.]+)%2C([\p{Nd}.]+)/u.exec(page);
  const ll = /map-widget\/v1\/\?ll=([\p{Nd}.]+)%2C([\p{Nd}.]+)/u.exec(page);
  if (poi) [rec["lat"], rec["lng"]] = cleanCoord(poi[2], poi[1]);
  else if (ll) [rec["lat"], rec["lng"]] = cleanCoord(ll[2], ll[1]);
  fillCity(rec);
  const fl = pyre(/Հարկերի քանակ\s*[՝:`]?\s*([^\n]+)/u).exec(body);
  if (fl) rec["floors"] = pyStrip(fl[1]!);
  rec["phones"] = ["+374 55 200707"];
  rec["website"] = url;
  rec["images"] = dedupe_([...page.matchAll(/class="popup-img[^"]*" href="(https?:\/\/[^"]+)"/gu)].map((x) => x[1]!)).slice(0, MAX_IMAGES);
  rec["apartments"] = apartmentsSummary(argoUnits(page));
  const stats = [...ov].filter(([k]) => k !== "Կառուցապատող").map(([k, v]) => `${k}: ${v}`).join("; ");
  rec["description"] = short(`${stats}. ${body}`);
  rec["type"] = "residential";
  return rec;
}

/** All projects linked from ar-go.am/projects. */
export async function scrapeArgo(): Promise<Rec[]> {
  const listing = await fetch(`${ARGO}/projects`);
  const urls = dedupe_(listing.match(/https:\/\/ar-go\.am\/project\/[a-z0-9-]+/gu) ?? []).sort(pyCompare);
  const out: Rec[] = [];
  for (const u of urls) {
    const r = await argoRecord(u);
    if (r) out.push(r);
  }
  return out;
}

// ----------------------------------------------------------------------------- acba.am
export const ACBA_PAGE = "https://www.acba.am/hy/individuals/loans/mortgage/constructors";

/** Pair consecutive <p><strong>Label</strong></p><p>value</p> blocks from ACBA item HTML. */
export function acbaFields(contentHtml: string): Map<string, string> {
  const paras = [...contentHtml.matchAll(/<p[^>]*>(.*?)<\/p>/gsu)].map((p) => stripTags(p[1])).filter((p) => p);
  const fields = new Map<string, string>();
  let i = 0;
  while (i < paras.length - 1) {
    const label = pyStrip(paras[i]!.replace(/[ *:]+$/u, ""));
    if (cpLen(label) < 60 && !/\p{Nd}{3}/u.test(label)) {
      fields.set(label, paras[i + 1]!);
      i += 2;
    } else i += 1;
  }
  return fields;
}

/** Convert an ACBA ng-state 'product_developer' item into a schema record. */
export function acbaRecord(item: Rec): Rec {
  const rec = blank("acba.am", `${ACBA_PAGE}#${pyStr(item["id"])}`);
  const f = acbaFields(pyOr(item["content"], ""));
  const get = (...keys: string[]) => {
    for (const [k, v] of f) for (const key of keys) if (k.includes(key)) return v;
    return "";
  };
  rec["title"] = pyStrip(String(pyOr(item["title"], "")));
  rec["developer"] = stripChars(stripTags(pyOr(item["description"], "")).replace(pyre(/^.*?Կառուցապատող[^\s]*\s*/u), ""), " -–");
  rec["address"] = get("Հասցե");
  [rec["city"], rec["district"]] = guessCityDistrict(rec["address"]);
  const status = get("Կարգավիճակ").toLowerCase();
  rec["status"] = /ավարտ|շահագործ/u.test(status) ? "completed" : /կառուց|շինարար/u.test(status) ? "under construction" : null;
  rec["floors"] = short(get("Հարկերի քանակ").replace(/^-$/u, ""), 60);
  rec["completion"] = normCompletion(get("Շահագործման ամսաթիվ", "ավարտ"));
  const price = get("1 ք.մ");
  rec["price_currency_raw"] = price;
  const num = pricePerM2(price);
  if (num && /\$|usd|դոլար/iu.test(price)) rec["price_min_usd_m2"] = num;
  else if (num) rec["price_min_amd_m2"] = num;
  [rec["price_min_amd_m2"], rec["price_min_usd_m2"]] = sanePrice(rec["price_min_amd_m2"], rec["price_min_usd_m2"]);
  rec["phones"] = phonesFrom(get("Հեռախոս"));
  const email = /[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+\.[\p{L}\p{N}_.]+/u.exec(get("Էլ"));
  if (email) rec["email"] = email[0];
  const web = get("Կայք");
  if (web) splitSocial(web.match(pyre(/https?:\/\/\S+|www\.\S+/gu)) ?? [], rec);
  if (truthy(item["image"])) rec["images"] = [item["image"]];
  rec["type"] = "residential";
  rec["description"] = short([...f].filter(([k]) => !k.includes("Կոնտակտ") && !k.includes("Բանկից")).map(([k, v]) => `${k}: ${v}`).join("; "));
  return rec;
}

/** Projects from ACBA bank's 'apartments from developers' page (Angular transfer state). */
export async function scrapeAcba(): Promise<Rec[]> {
  const page = await fetch(ACBA_PAGE);
  const m = /<script id="ng-state" type="application\/json">(.*?)<\/script>/su.exec(page);
  if (!m) {
    note("  ! acba ng-state not found");
    return [];
  }
  let state: Map<string, unknown>;
  try {
    state = loadOrdered(m[1]!);
  } catch (e) {
    if (e instanceof SyntaxError) return [];
    throw e;
  }
  let items: Rec[] = [];
  for (const v of state.values()) {
    const b = isDict(v) ? v["b"] : null;
    if (isDict(b) && b["tmp_type"] === "product_developers") {
      items = (pyOr(b["items"], []) as Rec[]).filter((x) => x["tmp_type"] === "product_developer");
      break;
    }
  }
  return items.map(acbaRecord);
}

// ----------------------------------------------------------------------------- evoca.am
export const EVOCA_PAGE = "https://www.evoca.am/en/construction-companies";
const EVOCA_LABELS = pyre(/(Project|Developer|Builder|Constructor|Phone|Tel\.?|Address(?:es)?|Adress|Аdress|Building adress|Office Adress|Sales Manager|Website|The loan is provided)\s*[:։]/u);

/** Convert the `idx`-th Evocabank accordion entry into a schema record. */
export function evocaRecord(idx: number, title: string, body: string): Rec {
  const rec = blank("evoca.am", `${EVOCA_PAGE}#${idx}-${stripChars(title.toLowerCase().replace(/[^a-z0-9]+/gu, "-"), "-")}`);
  let text = stripTags(body.replace(/<table.*?<\/table>/gsu, " "));
  text = text.replace(pyre(/\s*\n\s*/gu), " ");
  const field = (...names: string[]): string => {
    const parts = text.split(EVOCA_LABELS);
    for (let i = 1; i < parts.length - 1; i += 2) {
      if (names.map((n) => n.toLowerCase()).includes(parts[i]!.toLowerCase().replace(/\.+$/u, ""))) return stripChars(parts[i + 1]!, " \"'");
    }
    return "";
  };
  const project = field("Project");
  rec["developer"] = pyStrip(field("Developer", "Builder", "Constructor").replace(/["«»“”]/gu, "")) || title;
  rec["title"] = project || title;
  rec["address"] = field("Building adress", "Address", "Addresses", "Adress", "Аdress") || field("Office Adress");
  [rec["city"], rec["district"]] = guessCityDistrict(rec["address"]);
  rec["phones"] = phonesFrom(field("Phone", "Tel", "Tel."));
  const web = field("Website");
  if (web) rec["website"] = web.startsWith("http") ? web : `https://${web}`;
  // src is HTML: «SV&amp;GA4.jpg» is the file SV&GA4.jpg
  rec["images"] = [...body.matchAll(/<img[^>]+src="([^"]+)"/gu)]
    .map((m) => decodeHTML(m[1]!))
    .map((src) => (src.startsWith("/") ? `https://www.evoca.am${src}` : src))
    .slice(0, MAX_IMAGES);
  rec["type"] = "residential";
  rec["description"] = short(text);
  return rec;
}

/** Partner construction companies/projects listed by Evocabank. */
export async function scrapeEvoca(): Promise<Rec[]> {
  const page = await fetch(EVOCA_PAGE);
  const blocks = [...page.matchAll(pyre(/<span class="accordion__title-text[^"]*">(.*?)<\/span>\s*<\/div>\s*<div class="accordion__content[^"]*">(.*?)<\/div>\s*<\/div>/gsu))];
  return blocks.map((m, i) => evocaRecord(i + 1, stripTags(m[1]), m[2]!));
}

// ----------------------------------------------------------------------------- byblosbankarmenia.am
export const BYBLOS_PAGE = "https://www.byblosbankarmenia.am/en/developers";

/** One Byblos developer card (title, image path, text HTML) as a schema record. */
export function byblosRecord(titleHtml: string, img: string, body: string): Rec {
  const title = stripTags(titleHtml);
  const rec = blank("byblosbankarmenia.am", `${BYBLOS_PAGE}#${stripChars(title.toLowerCase().replace(/[^a-z0-9]+/gu, "-"), "-")}`);
  const text = stripTags(body);
  rec["title"] = title;
  let m: RegExpExecArray | null;
  if ((m = pyre(/Address:\s*([^\n]+)/u).exec(text))) rec["address"] = pyStrip(m[1]!);
  else if ((m = new RegExp(`${B}at ([\\p{Nd}/]+ [A-Z][\\p{L}\\p{N}_. ]+?)\\.`, "u").exec(text))) rec["address"] = m[1];
  else if ((m = new RegExp(`on ([A-Z]\\. [A-Z]${W}+ Street)`, "u").exec(text))) rec["address"] = m[1];
  [rec["city"], rec["district"]] = guessCityDistrict(rec["address"]);
  rec["city"] = rec["city"] || "Yerevan";
  if ((m = new RegExp(`${WB}([\\p{L}\\p{N}_ ]+ LLC)${E}`, "u").exec(title))) rec["developer"] = m[1];
  rec["phones"] = phonesFrom(text);
  const links = [...body.matchAll(/href="(https?:\/\/[^"]+)"/gu)].map((x) => x[1]!);
  rec["website"] = links.length ? links[0] : "";
  if (pyStrip(img)) rec["images"] = [`https://www.byblosbankarmenia.am/${pyStrip(img).replace(/^\/+/, "")}`];
  rec["type"] = "residential";
  rec["status"] = text.includes("being constructed") ? "under construction" : null;
  rec["description"] = short(text);
  return rec;
}

/** Partner developer cards on Byblos Bank Armenia's developers page. */
export async function scrapeByblos(): Promise<Rec[]> {
  const page = await fetch(BYBLOS_PAGE);
  const cards = page.matchAll(pyre(/<div class="hidden_title">(.*?)<\/div>\s*<div class="hidden_image">(.*?)<\/div>\s*<div class="hidden_text">(.*?)<\/div>\s*<div class="hidden_address">/gsu));
  return [...cards].map((m) => byblosRecord(m[1]!, m[2]!, m[3]!));
}

// ----------------------------------------------------------------------------- main
export const SOURCES: [string, () => Promise<Rec[]>][] = [
  ["myhome.am", scrapeMyhome], ["redgroup.am", scrapeRedgroup],
  ["novostroiki-yerevan.com", scrapeNovostroiki], ["ar-go.am", scrapeArgo],
  ["acba.am", scrapeAcba], ["evoca.am", scrapeEvoca], ["byblosbankarmenia.am", scrapeByblos],
];

/** Drop duplicate records sharing source + source_url (first wins). */
export function dedupe(records: Rec[]): Rec[] {
  const seen = new Set<string>();
  const out: Rec[] = [];
  for (const r of records) {
    const key = JSON.stringify([r["source"], r["source_url"]]);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

/** Atomically write the output JSON. */
export function write(records: Rec[]): void {
  writeText(paths.out, pyDumps(records, { ensureAscii: false, indent: 1 }));
}

/** Print per-source coverage stats. */
export function report(records: Rec[]): void {
  const by = new Map<string, Rec[]>();
  for (const r of records) by.set(r["source"], [...(by.get(r["source"]) ?? []), r]);
  for (const [src, rs] of by) {
    const coords = rs.filter((r) => r["lat"] !== null).length;
    const addrOnly = rs.filter((r) => r["lat"] === null && !!r["address"]).length;
    const price = rs.filter((r) => truthy(r["price_min_usd_m2"]) || truthy(r["price_min_amd_m2"])).length;
    const imgs = rs.filter((r) => truthy(r["images"])).length;
    const devs = new Set(rs.map((r) => r["developer"]).filter((d) => d)).size;
    console.log(`${src}: ${rs.length} projects, ${devs} developers, coords ${coords}, address-only ${addrOnly}, price ${price}, images ${imgs}`);
  }
}

/** Run the selected (default: all) catalog scrapers, rewriting the output after each. */
export async function main(selected: string[] = process.argv.slice(2)): Promise<number> {
  const existing: Rec[] = existsSync(paths.out) && selected.length ? JSON.parse(readFileSync(paths.out, "utf8")) : [];
  let records = existing.filter((r) => !selected.includes(r["source"]));
  for (const [name, fn] of SOURCES) {
    if (selected.length && !selected.includes(name)) continue;
    note(`== ${name}`);
    let got: Rec[];
    try {
      got = await fn();
    } catch (e) {
      note(`  ! ${name} failed: ${e instanceof Error ? `${e.name}(${JSON.stringify(e.message)})` : e}`);
      continue;
    }
    note(`   ${got.length} records`);
    records = dedupe([...records, ...got]);
    write(records);
  }
  report(records);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
