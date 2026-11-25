/**
 * Merge scraped sources into web/data/projects.json with derived analytics.
 *
 * Adds: normalized USD/AMD prices, inferred developer groups, status, deduplication
 * across sources, and a per-district price benchmark used for "opportunity" ranking.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStatus } from "./audit_links.ts";
import { addElevations } from "./elevation.ts";
import { writeText } from "./fetch.ts";
import { B, locate, mentionedPlace, normalizeTown, provinceHint } from "./geo_admin.ts";
import { locationConsensus } from "./geo_audit.ts";
import { geocode, geocodeDisplay } from "./geocode.ts";
import type { Hit } from "./geocode.ts";
import * as linkFixes from "./link_fixes.ts";
import { pyCompare, pyDumps, pyRound, median, today as pyToday } from "./pycompat.ts";
import { impliedObservation, observation, reconcile } from "./price_audit.ts";
import * as projectFixes from "./project_fixes.ts";
import { findResearch, loadResearch, publicResearch, scoreDeveloper } from "./reputation.ts";
import { PY_SPACE, SequenceMatcher, pyStrip, truthy } from "./textutil.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const KP = join(ROOT, "web", "data", "karucapatoxic.json");
const ENRICH = join(HERE, "website_enrichment.json");
const DEVELOPERS = join(HERE, "developers_master.json");
const GEO_OVERRIDES_FILE = join(HERE, "geo_overrides.json");
const DROPPED_IDS_FILE = join(HERE, "dropped_ids.json");
const DEV_ALIASES_FILE = join(HERE, "developer_aliases.json");
const MERGE_OVERRIDES_FILE = join(HERE, "merge_overrides.json");
const OUT = join(ROOT, "web", "data", "projects.json");

/** Loose project record: the dataset is untyped JSON. */
export type Project = Record<string, any>;
type Dict = Record<string, any>;

const readJson = (path: string): any => JSON.parse(readFileSync(path, "utf8"));
const GEO_OVERRIDES: Dict = existsSync(GEO_OVERRIDES_FILE) ? readJson(GEO_OVERRIDES_FILE) : {};
const DEV_ALIASES: Dict = existsSync(DEV_ALIASES_FILE) ? readJson(DEV_ALIASES_FILE) : {};
const get = (o: Dict, k: string): any => (Object.hasOwn(o, k) ? o[k] : undefined);

export const FALLBACK_AMD_PER_USD = 385.0;
export const GENERIC_DOMAINS = new Set([
  "facebook.com", "instagram.com", "t.me", "gmail.com", "mail.ru", "yandex.ru", "yahoo.com",
  "dignisi.am", "norakaruyc.info", "hsbc.am", "list.am", "google.com", "company-name",
]);
export const SOURCE_NAMES: Record<string, string> = { "dignisi": "dignisi.am", "geoln": "geoln.com", "ac-box": "ac-box.com", "etagi": "yerevan.etagi.com" };
export const TYPE_LABELS: Record<string, string> = { "1": "Apartments", "2": "Houses / townhouses" };
const sourceName = (source: unknown): unknown => (typeof source === "string" && Object.hasOwn(SOURCE_NAMES, source) ? SOURCE_NAMES[source] : (source ?? null));

/** Stage checkpoints for the parity harness: replace `probe.stage` to capture the data after each stage. */
export const probe = { stage: (_name: string, _value: unknown): void => {} };

/** Where the day's AMD/USD rate comes from; parity runs replace `rates.amdPerUsd` (module exports can't be stubbed). */
export const rates = { amdPerUsd };

/** (AMD per USD, the provider's update time), or the fallback rate when the lookup fails. */
async function amdPerUsd(): Promise<[number, string]> {
  try {
    const res = await fetch("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d: any = await res.json();
    const rate = Number(d["rates"]["AMD"]);
    if (!Number.isFinite(rate)) throw new Error("no AMD rate");
    return [rate, d["time_last_update_utc"] ?? ""];
  } catch (e) {
    console.error(`rate fetch failed (${e instanceof Error ? e.message : e}); using fallback`);
    return [FALLBACK_AMD_PER_USD, "fallback"];
  }
}

// ---------------------------------------------------------------------------------- Python formatting

/** Dict keys whose number was written as a float (`35.0`) in the source JSON: Python prints those with ".0". */
const FLOAT_KEYS = new WeakMap<object, Set<string>>();

/** Record that `obj[key]` is a float even though its value is whole (tests; `loadJson` does it for files). */
export function markFloat(obj: object, ...keys: string[]): void {
  const seen = FLOAT_KEYS.get(obj) ?? new Set<string>();
  for (const k of keys) seen.add(k);
  FLOAT_KEYS.set(obj, seen);
}

const isFloat = (obj: object, key: string): boolean => FLOAT_KEYS.get(obj)?.has(key) ?? false;

/** `json.loads` of a file that remembers which whole numbers were floats, for the f-strings that print them. */
export function loadJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"), function (this: any, key: string, value: any, context?: { source?: string }) {
    if (typeof value === "number" && Number.isInteger(value) && /[.eE]/.test(context?.source ?? "")) markFloat(this, key);
    return value;
  });
}

/** `str(v)` / an f-string field: whole floats keep their ".0", None and booleans print as in Python. */
export function pyStr(v: unknown, float = false): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isInteger(v) && float ? `${pyDumps(v)}.0` : pyDumps(v);
  return String(v);
}

/** `f"{v:,}"` for a number: thousands separators, ".0" on whole floats. */
export function pyComma(v: number, float = false): string {
  const [int = "", frac] = pyStr(v, float).split(".");
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac === undefined ? "" : `.${frac}`);
}

const len = (s: string): number => [...s].length;
const pyOr = (a: any, b: any): any => (truthy(a) ? a : b);
const stripChars = (s: string, chars: string): string => {
  const cs = [...chars];
  const a = [...s];
  let i = 0;
  let j = a.length;
  while (i < j && cs.includes(a[i]!)) i++;
  while (j > i && cs.includes(a[j - 1]!)) j--;
  return a.slice(i, j).join("");
};
const emptyish = (x: unknown): boolean => x === null || x === undefined || x === "" || (Array.isArray(x) && x.length === 0) || (typeof x === "object" && x !== null && !Array.isArray(x) && Object.keys(x).length === 0);
/** `val in (None, "", [])` */
const blank = (x: unknown): boolean => x === null || x === undefined || x === "" || (Array.isArray(x) && x.length === 0);
const sameKeys = (a: Set<unknown>, b: Set<unknown>): boolean => [...a].some((x) => b.has(x));
const W = "[\\p{L}\\p{N}_]";

// ---------------------------------------------------------------------------------------------- numbers

const NUM_RE = new RegExp(`\\p{Nd}[\\p{Nd}${PY_SPACE},]*\\.?\\p{Nd}*`, "u");

/** A positive finite number from a number or a string such as "1 200,5 $"; null otherwise. */
export function num(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "number") return v > 0 && Number.isFinite(v) ? v : null;
  const m = NUM_RE.exec(String(v));
  if (!m) return null;
  const text = pyStrip(m[0].replaceAll(" ", "").replaceAll(",", ""));
  const f = text === "" ? NaN : Number(text);
  return Number.isNaN(f) || !(f > 0) ? null : f;
}

// ----------------------------------------------------------------------------------------------- URLs

/** `urllib.parse.urlparse(url).netloc` */
export function netloc(url: string): string {
  let u = url.replace(/^[\u0000- ]+/, "").replace(/[\t\r\n]/g, "");
  const colon = u.indexOf(":");
  if (colon > 0 && /^[A-Za-z][A-Za-z0-9+.-]*$/.test(u.slice(0, colon))) u = u.slice(colon + 1);
  if (!u.startsWith("//")) return "";
  const rest = u.slice(2);
  const end = rest.search(/[/?#]/);
  return end === -1 ? rest : rest.slice(0, end);
}

const noWww = (host: string): string => (host.startsWith("www.") ? host.slice(4) : host);

export function registrableDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  const host = noWww(netloc(url.includes("://") ? url : "http://" + url).toLowerCase());
  const parts = host.split(".");
  return parts.length >= 2 ? parts.slice(-2).join(".") : null;
}

export function humanize(key: string): string {
  key = key.replace(/\.(am|com|ru|net|org|info)$/u, "");
  key = key.replace(/\p{Nd}+$/u, "");
  key = key.replace(/(llc|ltd)$/u, "");
  const words = key.split(/[._-]+/).filter(Boolean).map((w) => {
    const [head = ""] = w;
    return head.toUpperCase() + w.slice(head.length).toLowerCase();
  });
  return words.join(" ") || key;
}

/** Group projects without a named developer by website/email/facebook identity: [name, inferred]. */
export function inferDeveloper(p: Project): [string, boolean] {
  if (truthy(p["developer"])) return [p["developer"], false];
  const dom = registrableDomain(p["website"]);
  if (dom && !GENERIC_DOMAINS.has(dom)) return [humanize(dom.split(".")[0]!), true];
  const email = pyStrip(String(p["email"] || "").toLowerCase());
  if (email.includes("@")) {
    const at = email.indexOf("@");
    const local = email.slice(0, at);
    const edom = email.slice(at + 1);
    if (!GENERIC_DOMAINS.has(edom) && !edom.startsWith("company-name")) return [humanize(edom.split(".")[0]!), true];
    if (!["company-name", "info", "sales"].includes(local)) return [humanize(local), true];
  }
  const fb: string = pyOr(truthy(p["social"]) ? p["social"]["facebook"] : null, "");
  const m = /facebook\.com\/(?!profile\.php|groups|p\/)([A-Za-z0-9.-]+)/u.exec(fb);
  if (m) return [humanize(m[1]!), true];
  return ["Unknown developer", true];
}

// -------------------------------------------------------------------------------------- prices, dates

/** (USD, AMD) rounded to whole units; a bare figure under 20000 counts as USD. */
export function toUsdAmd(value: number | null, currency: string | null | undefined, rate: number): [number | null, number | null] {
  if (value === null) return [null, null];
  const cur = (currency || "").toUpperCase();
  if (cur === "USD" || (!cur && value < 20000)) return [pyRound(value), pyRound(value * rate)];
  return [pyRound(value / rate), pyRound(value)];
}

const ROMAN_Q: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4 };
const SP = `[${PY_SPACE}]`;
const ISO_FULL = /^\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2}[^\n]*$/u;
const ISO_MONTH = /^\p{Nd}{4}-\p{Nd}{2}$/u;
const YEAR_RE = /(20[1-4]\p{Nd})/u;
const ROMAN_RE = new RegExp(`${B}(iv|iii|ii|i)${B}`, "u");
const QUARTER_RE = new RegExp(`q${SP}*([1-4])|([1-4])${SP}*(?:кв|quarter|եռամսյակ)`, "u");

/** Normalize '2027', '2027-06', 'IV 2028', 'III квартал 2022', 'Q3 2027' to an ISO end-of-period date. */
export function parseCompletion(v: unknown): string | null {
  if (typeof v !== "string" || !pyStrip(v)) return null;
  const t = pyStrip(v).toLowerCase();
  if (ISO_FULL.test(t)) return [...t].slice(0, 10).join("");
  if (ISO_MONTH.test(t)) return t + "-28";
  const year = YEAR_RE.exec(t);
  if (!year) return null;
  const q = ROMAN_RE.exec(t) ?? QUARTER_RE.exec(t);
  if (q) {
    const roman = q[1];
    const n = roman !== undefined && Object.hasOwn(ROMAN_Q, roman) ? ROMAN_Q[roman]! : Number(q.slice(1).find((g) => g))!;
    return `${year[1]}-${String(n * 3).padStart(2, "0")}-28`;
  }
  return `${year[1]}-12-31`;
}

const START_RE = new RegExp(
  "(?:start(?:ed)?(?:\\s+of)?(?:\\s+the)?(?:\\s+construction)?|construction\\s+(?:began|started)|launch(?:ed)?|groundbreaking|начало\\s+строительства|շինարարության\\s+մեկնարկ)" +
  `[^0-9]{0,25}(?:(\\p{Nd}{1,2})[./](\\p{Nd}{4}|\\p{Nd}{2})${B}|(20[12]\\p{Nd}))`, "iu");
export const TYPICAL_BUILD_MONTHS = 36;

/** Construction start date mentioned in free text, e.g. 'Start of the construction 06/21'. */
export function startFromText(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const m = START_RE.exec(t || "");
    if (!m) continue;
    if (m[3]) return `${m[3]}-01-01`;
    const month = Number(m[1]);
    let year = Number(m[2]);
    if (m[2]!.length === 2) year += 2000;
    if (1 <= month && month <= 12 && 2010 <= year && year <= 2035) return `${year}-${String(month).padStart(2, "0")}-01`;
  }
  return null;
}

/** A calendar day: [year, month, day]. */
export type Day = [number, number, number];

/** `date.fromisoformat`: YYYY-MM-DD or YYYYMMDD of a real calendar day, else null (Python raises ValueError). */
export function parseDay(s: string): Day | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return y >= 1 && mo >= 1 && mo <= 12 && d >= 1 && d <= dim[mo - 1]! ? [y, mo, d] : null;
}

const dayKey = (d: Day): number => d[0] * 10000 + d[1] * 100 + d[2];
const todayDay = (): Day => parseDay(pyToday())!;
const first10 = (s: string): string => [...s].slice(0, 10).join("");

export function monthsBetween(a: Day, b: Day): number {
  return (b[0] - a[0]) * 12 + (b[1] - a[1]) + (b[2] - a[2]) / 30;
}

/**
 * Classify build progress into finished / in progress / just started / not started / unknown.
 *
 * Uses start and completion dates when both are known (progress = elapsed / total). Without a start
 * date it assumes a typical ~3-year build before completion and marks the stage as estimated.
 * `today` is an ISO date (default: the current day).
 */
export function constructionStage(p: Project, today: string | null = null): void {
  const now = today ? parseDay(today)! : todayDay();
  const status = p["status"];
  const start = pyOr(p["start"], startFromText(p["description"], p["description_site"], p["completion_text"])) ?? null;
  p["start"] = start;
  let end: Day | null = null;
  let begin: Day | null = null;
  const e = truthy(p["completion"]) ? parseDay(first10(p["completion"])) : null;
  const b = truthy(start) ? parseDay(first10(start)) : null;
  if (!((truthy(p["completion"]) && !e) || (truthy(start) && !b))) [end, begin] = [e, b];
  let estimated = false;
  let stage: string;
  if (status === "planned" || (begin && dayKey(begin) > dayKey(now))) stage = "not started";
  else if (status === "completed" || (end && dayKey(end) <= dayKey(now))) stage = "finished";
  else if (end) {
    if (!begin) {
      estimated = true;
      const monthsLeft = monthsBetween(now, end);
      stage = monthsLeft > TYPICAL_BUILD_MONTHS + 12 ? "not started" : monthsLeft > TYPICAL_BUILD_MONTHS * 0.75 ? "just started" : "in progress";
    } else {
      const total = Math.max(monthsBetween(begin, end), 1);
      const progress = monthsBetween(begin, now) / total;
      stage = progress < 0.25 ? "just started" : "in progress";
      p["progress_pct"] = pyRound(Math.min(Math.max(progress, 0), 1) * 100);
    }
  } else if (status === "under construction") [stage, estimated] = ["in progress", true];
  else stage = "unknown";
  [p["stage"], p["stage_estimated"]] = [stage, estimated];
}

/** Sort key of a verdict file: its date, or a batch number mapped to the first batch day. */
export function verifiedFileKey(stem: string): [string, string] {
  const m = /(202\d{5})/.exec(stem);
  if (m) return [m[1]!, stem];
  const m2 = /_(\d+)$/.exec(stem);
  if (m2) return [`20260914_${String(Number(m2[1])).padStart(2, "0")}`, stem];
  return ["99999999", stem];
}

const compareKeys = (a: [string, string], b: [string, string]): number => pyCompare(a[0], b[0]) || pyCompare(a[1], b[1]);

/** The scraper/ files matching `pattern`, as [path, stem] oldest verdict first. */
function verifiedFiles(pattern: RegExp): [string, string][] {
  const stems = readdirSync(HERE).filter((n) => pattern.test(n)).map((n) => n.slice(0, -".json".length));
  return stems.sort((a, b) => compareKeys(verifiedFileKey(a), verifiedFileKey(b))).map((s) => [join(HERE, `${s}.json`), s]);
}

/** The rows of a verdict file (a JSON list; anything else holds no rows). */
const rowsOf = (path: string): Dict[] => {
  const rows = readJson(path);
  return Array.isArray(rows) ? rows : [];
};

const isDict = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);

export function loadStageVerifications(): Record<string, Dict> {
  const out: Record<string, Dict> = {};
  for (const [file] of verifiedFiles(/^stage_verified_.*\.json$/)) {
    for (const v of rowsOf(file)) {
      if (!isDict(v) || !truthy(v["id"])) continue;
      if (truthy(v["withdrawn"])) { // a later check found the earlier ones rested on a wrong or dead page
        delete out[v["id"]];
        continue;
      }
      // newer checks override field by field, so a numbers-only check keeps an earlier stage verdict
      const prev = Object.hasOwn(out, v["id"]) ? out[v["id"]]! : {};
      out[v["id"]] = { ...prev, ...Object.fromEntries(Object.entries(v).filter(([, val]) => !blank(val))) };
    }
  }
  return out;
}

/** An ISO date from a year, year-month or full date (end of the period when `end`). */
export function iso(value: unknown, end: boolean): string | null {
  if (typeof value !== "string" || !/^\d{4}/.test(value)) return null;
  if (/^\d{4}$/.test(value)) return end ? `${value}-12-31` : `${value}-01-01`;
  if (/^\d{4}-\d{2}$/.test(value)) return end ? `${value}-28` : `${value}-01`;
  return first10(value);
}

/** Override the inferred construction stage with a manual check (scraper/stage_verified_*.json). */
export function applyStageVerification(p: Project, checks: Record<string, Dict>): void {
  const key = [p["id"], ...(p["merged_ids"] ?? [])].find((i) => Object.hasOwn(checks, i));
  const v = key === undefined ? undefined : checks[key];
  if (!v || !truthy(v)) return;
  if ((typeof v["floors"] === "string" || (typeof v["floors"] === "number" && Number.isInteger(v["floors"]))) && pyStrip(String(v["floors"]))) {
    p["floors"] = pyStrip(String(v["floors"]));
  }
  if (iso(v["completion"], true)) {
    p["completion"] = iso(v["completion"], true);
    p["completion_year"] = Number(p["completion"].slice(0, 4));
  }
  if (v["stage"] === null || v["stage"] === undefined || v["stage"] === "unknown") return;
  if (v["stage"] === "not a project") {
    p["not_a_project"] = true;
    return;
  }
  [p["stage"], p["stage_estimated"]] = [v["stage"], v["confidence"] === "low"];
  p["start"] = pyOr(iso(v["start"], false), p["start"] ?? null) ?? null;
  if (iso(v["completion"], true)) {
    p["completion"] = iso(v["completion"], true);
    p["completion_year"] = Number(p["completion"].slice(0, 4));
  }
  const status: Record<string, string> = { "finished": "completed", "not started": "planned" };
  p["status"] = Object.hasOwn(status, v["stage"]) ? status[v["stage"]] : "under construction";
  p["stage_check"] = Object.fromEntries(["confidence", "evidence_url", "evidence", "imagery", "notes"].filter((k) => truthy(v[k])).map((k) => [k, v[k]]));
}

export function statusOf(completion: string | null | undefined): string {
  if (!completion) return "unknown";
  const d = parseDay(first10(completion));
  return d ? (dayKey(d) <= dayKey(todayDay()) ? "completed" : "under construction") : "unknown";
}

// ---------------------------------------------------------------------------------- source conversion

const KP_KEYS = [
  "id", "source", "source_url", "title", "title_am", "title_ru", "developer", "developer_slug",
  "region", "district", "address", "sales_address", "lat", "lng", "completion", "floors",
  "phones", "email", "website", "social", "working_hours", "images", "videos", "description",
  "popularity", "price_updated", "developer_website", "developer_logo", "developer_about",
  "income_tax_refund",
];

/** A karucapatoxic.am row in the dataset's shape, prices converted at `rate`. */
export function fromKarucapatoxic(p: Project, rate: number): Project {
  const cur: string | null = truthy(p["currency"]) ? p["currency"] : null;
  const [loUsd, loAmd] = toUsdAmd(num(p["price_m2_min"]), cur, rate);
  const [hiUsd, hiAmd] = toUsdAmd(num(p["price_m2_max"]), cur, rate);
  let [aptUsd, aptAmd] = toUsdAmd(num(p["min_apartment_price"]), cur, rate);
  if (loUsd && aptUsd && aptUsd < loUsd) aptUsd = aptAmd = null; // apartment price mis-entered per m²
  const base: Project = {};
  for (const k of KP_KEYS) base[k] = p[k] ?? null;
  const priceMin = num(p["price_m2_min"]);
  const perM2 = (x: Dict, key: string): [number | null, number | null] => toUsdAmd(num(x[key]), cur, rate);
  return {
    ...base,
    phones: (truthy(p["phones"]) ? p["phones"] : []).filter((s: string) => truthy(s) && pyStrip(s)).map((s: string) => pyStrip(s)),
    kind: typeof p["type"] === "string" && Object.hasOwn(TYPE_LABELS, p["type"]) ? TYPE_LABELS[p["type"]] : "Apartments",
    currency_raw: cur,
    usd_m2_min: loUsd, usd_m2_max: hiUsd || loUsd,
    amd_m2_min: loAmd, amd_m2_max: hiAmd || loAmd,
    usd_from: aptUsd, amd_from: aptAmd,
    min_area_m2: num(p["min_area_m2"]),
    start: p["start"] ?? null,
    sold_out: truthy(p["sold_out"]),
    address_am: p["address_am"] ?? null,
    prices_by_floor: (truthy(p["prices_by_floor"]) ? p["prices_by_floor"] : [])
      .filter((x: Dict) => num(x["price"]))
      .map((x: Dict) => ({ floors: x["floors"] ?? null, rooms: x["rooms"] ?? null, usd_m2: perM2(x, "price")[0], amd_m2: perM2(x, "price")[1] })),
    prices_by_rooms: (truthy(p["prices_by_rooms"]) ? p["prices_by_rooms"] : []).map((x: Dict) => ({
      rooms: x["room"] ?? null, area_min: num(x["minArea"]), area_max: num(x["maxArea"]),
      usd_from: perM2(x, "minPrice")[0], amd_from: perM2(x, "minPrice")[1],
      usd_to: perM2(x, "maxPrice")[0], amd_to: perM2(x, "maxPrice")[1],
    })),
    geo_precision: "exact",
    geo_obs: p["lat"] !== null && p["lat"] !== undefined ? [{ source: "karucapatoxic.am", lat: p["lat"], lng: p["lng"], address: p["address"] ?? null }] : [],
    price_obs: [
      priceMin ? observation("karucapatoxic.am", { ...(loUsd === priceMin ? { usd: priceMin } : { amd: priceMin }), raw: `${pyStr(p["price_m2_min"])} ${cur || ""}/m²` }) : null,
      impliedObservation("karucapatoxic.am", p["min_apartment_price"], p["min_area_m2"], cur,
        { raw: `apartment ${pyStr(p["min_apartment_price"])} ${cur || ""} / ${pyStr(p["min_area_m2"])} m²` }),
    ].filter((o) => o),
    sources: [{ name: "karucapatoxic.am", url: p["source_url"] ?? null }],
  };
}

export function roomsFromExtra(rows: unknown, rate: number): Dict[] {
  const out: Dict[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isDict(r)) continue;
    const [usd, amd] = toUsdAmd(num(r["price_from"]), r["currency"], rate);
    const [areaMin, areaMax] = [num(r["area_min"]), num(r["area_max"])];
    if (usd || areaMin) {
      out.push({ rooms: String(pyOr(r["rooms"], "")) || null, area_min: areaMin, area_max: areaMax, usd_from: usd, amd_from: amd, usd_to: null, amd_to: null });
    }
  }
  return out;
}

export const PLACE_TYPES = new Set(["city", "town", "village", "hamlet", "suburb", "neighbourhood", "quarter", "administrative", "isolated_dwelling", "locality"]);

/** Geocode hit lies in (or Nominatim names) the expected province. */
export function inProvince(hit: { lat: number; lng: number; display?: string | null }, province: string): boolean {
  return locate(hit.lat, hit.lng)[0] === province || (hit.display || "").includes(`${province} Province`);
}

/**
 * Give `base` the git-HEAD ID of `other` when base only has a fresh one, so a merged project keeps
 * its published ID (site URLs, verdict files) whichever record happens to survive the merge.
 */
export function adoptKnownId(base: Project, other: Project, knownIds: Set<string>, projects: Project[]): boolean {
  if (knownIds.has(base["id"]) || !knownIds.has(other["id"]) || base["source"] === "karucapatoxic") return false; // kp-<n> IDs come from the source itself and are already stable
  if (projects.some((p) => p !== other && p !== base && p["id"] === other["id"])) return false;
  base["id"] = other["id"];
  return true;
}

/** Merge records listed together in scraper/merge_overrides.json (curated same-project groups, keyed by source URL). */
export function applyManualMerges(projects: Project[], knownIds: Set<string> = new Set()): [Project[], number] {
  if (!existsSync(MERGE_OVERRIDES_FILE)) return [projects, 0];
  let merged = 0;
  for (const group of readJson(MERGE_OVERRIDES_FILE) as Dict[]) {
    const urls = new Set<string>(group["urls"] || []);
    const members = projects.filter((p) => sameKeys(urls, new Set(p["sources"].map((s: Dict) => s["url"] ?? null))));
    if (members.length < 2) continue;
    let base: Project | undefined;
    if (truthy(group["survivor_id"])) base = members.find((p) => p["id"] === group["survivor_id"]);
    if (!base) base = pickSurvivor(members);
    for (const other of members) {
      if (other === base) continue;
      const oldId = base["id"];
      const adopted = !truthy(group["survivor_id"]) && adoptKnownId(base, other, knownIds, projects);
      (base["merged_ids"] ??= []).push(adopted ? oldId : other["id"]);
      if (base["title"].includes(" · ") && !other["title"].includes(" · ")) base["title"] = other["title"];
      if (base["geo_precision"] !== "exact" && other["geo_precision"] === "exact") [base["lat"], base["lng"], base["geo_precision"]] = [other["lat"], other["lng"], "exact"];
      mergeInto(base, other);
      merged++;
    }
    const drop = new Set(members.filter((m) => m !== base));
    projects = projects.filter((p) => !drop.has(p));
  }
  return [projects, merged];
}

/** The member to keep: a karucapatoxic record, then the most sources, then the most price observations (first wins ties). */
function pickSurvivor(members: Project[]): Project {
  const rank = (p: Project): number[] => [p["source"] === "karucapatoxic" ? 1 : 0, p["sources"].length, (p["price_obs"] || []).length];
  let best = members[0]!;
  for (const p of members) {
    const [a, b] = [rank(p), rank(best)];
    const i = a.findIndex((x, k) => x !== b[k]);
    if (i !== -1 && a[i]! > b[i]!) best = p;
  }
  return best;
}

const validCoords = (v: Dict): boolean => {
  const [lat, lng] = [v["lat"], v["lng"]];
  return typeof lat === "number" && typeof lng === "number" && 38.8 <= lat && lat <= 41.4 && 43.3 <= lng && lng <= 46.7;
};

/**
 * Apply manual location checks (scraper/geo_verified_*.json, oldest to newest).
 *
 * The newest check decides. A "correct" verdict confirms the pin the checker saw, which may itself come from an
 * earlier "moved" check — so its coordinates (or the latest earlier corrected coordinates) are applied, never the raw
 * source pin. Projects whose newest check is unlocatable without any coordinates are dropped.
 */
export function applyLocationVerifications(projects: Project[]): [Project[], string[]] {
  const history = new Map<string, Dict[]>();
  for (const [file] of verifiedFiles(/^geo_verified_.*\.json$/)) {
    for (const v of rowsOf(file)) {
      if (isDict(v) && truthy(v["id"])) history.set(v["id"], [...(history.get(v["id"]) ?? []), v]);
    }
  }
  const kept: Project[] = [];
  const unlocated: string[] = [];
  for (const p of projects) {
    const key = [p["id"], ...(p["merged_ids"] ?? [])].find((i) => history.has(i));
    const hist = key === undefined ? undefined : history.get(key);
    if (!hist) {
      kept.push(p);
      continue;
    }
    const v = hist[hist.length - 1]!;
    const verdict = v["verdict"];
    if (truthy(v["address"]) && ["moved", "unlocatable", "correct"].includes(verdict)) p["address"] = v["address"];
    if (verdict === "correct") {
      const src = validCoords(v) ? v : hist.slice(0, -1).reverse().find(validCoords);
      if (src) {
        [p["lat"], p["lng"]] = [src["lat"], src["lng"]];
        p["geo_precision"] = pyOr(v["precision"], pyOr(src["precision"], p["geo_precision"])) ?? null;
      }
      if (["district", "city"].includes(p["geo_precision"]) && !truthy(v["precision"])) p["geo_precision"] = "address";
      p["location_note"] = "location verified on source page";
    } else if (validCoords(v)) {
      const moved = pyRound(haversineM(p, { lat: v["lat"], lng: v["lng"] }));
      [p["lat"], p["lng"]] = [v["lat"], v["lng"]];
      p["geo_precision"] = pyOr(v["precision"], "address");
      p["location_note"] = `location corrected (${moved} m)${truthy(v["evidence"]) ? ": " + v["evidence"] : ""}`;
    } else {
      unlocated.push(p["title"]);
      continue;
    }
    p["location_check"] = Object.fromEntries(["verdict", "evidence_url", "evidence", "notes"].filter((k) => truthy(v[k])).map((k) => [k, v[k]]));
    kept.push(p);
  }
  return [kept, unlocated];
}

const OFFSETS = (step: number): number[] => [-step, 0, step];

/** The Yerevan test: whether any point of a 3x3 grid of `step`-degree offsets satisfies `test`. */
function anyAround(p: Project, step: number, test: (province: string | null, area: string | null) => boolean): boolean {
  return OFFSETS(step).some((dy) => OFFSETS(step).some((dx) => test(...locate(p["lat"] + dy, p["lng"] + dx))));
}

/** A geocode filter: the hit must lie in `place` (a Yerevan district or a town) or in Yerevan at all. */
function placeMatcher(place: string | null, province: string | null): (hit: Hit) => boolean {
  if (!place && province === "Yerevan") return (hit) => locate(hit.lat, hit.lng)[0] === "Yerevan";
  return (hit) => {
    if (!place) return true;
    const [, area] = locate(hit.lat, hit.lng);
    return province === "Yerevan" ? area === place : (area || "").startsWith(place) || (hit.display || "").toLowerCase().includes(place.toLowerCase());
  };
}

/**
 * Re-geocode projects whose coordinates contradict the district/town named in their address,
 * and distrust coordinates shared by several unrelated projects (source placeholders).
 */
export async function fixInconsistentLocations(projects: Project[]): Promise<void> {
  const shared = new Map<string, Set<string>>();
  for (const p of projects) {
    const key = `${pyRound(p["lat"], 4)},${pyRound(p["lng"], 4)}`;
    (shared.get(key) ?? shared.set(key, new Set()).get(key)!).add(pyOr(devKey(p["developer"]), normTitle(p["title"])));
  }
  for (const p of projects) {
    const placeholder = shared.get(`${pyRound(p["lat"], 4)},${pyRound(p["lng"], 4)}`)!.size >= 3;
    let [province, place] = mentionedPlace(p["address"] || "");
    const [actualProvince, actualArea] = locate(p["lat"], p["lng"]);
    let townOk = true;
    if (province === null && place && !(actualArea || "").startsWith(place)) {
      const center = await geocode(null, place, null); // town centre (towns without an OSM polygon)
      townOk = !!center && haversineM(p, center) < 4000;
    }
    let mismatch = !!place && !((province === "Yerevan" && actualProvince === "Yerevan" && actualArea === place) || (province === null && townOk));
    const saysYerevan = /^\s*yerevan/iu.test(String(p["region"] || "")) && actualProvince !== null && actualProvince !== "Yerevan";
    if (saysYerevan && !mismatch && !anyAround(p, 0.03, (pr) => pr === "Yerevan")) [mismatch, place, province] = [true, null, "Yerevan"]; // source says Yerevan but pin is >3 km outside
    if (!(placeholder || mismatch)) continue;
    const nearEdge = mismatch && !placeholder && anyAround(p, 0.006, (_, area) => area === place);
    if (nearEdge) continue; // within ~600 m of the named district: boundary ambiguity, keep source pin
    const city = province === "Yerevan" ? "Yerevan" : place;
    const hit = await geocode(p["address"], city, null, { accept: placeMatcher(place, province) });
    const reason = placeholder ? "shared placeholder coordinates" : `pin not in ${place || province}`;
    if (hit && (hit.precision === "address" || hit.precision === "street")) {
      p["location_note"] = `re-geocoded from address (${reason})`;
      [p["lat"], p["lng"], p["geo_precision"]] = [hit.lat, hit.lng, hit.precision];
    } else {
      p["location_note"] = `location uncertain (${reason})`;
      p["geo_precision"] = p["geo_precision"] === "exact" ? "district" : (p["geo_precision"] ?? null);
    }
  }
}

/** Separate offices/hotels and detached houses from apartment buildings so they don't skew $/m² benchmarks. */
export function classifyKind(p: Project): string {
  const text = `${p["title"] || ""} ${p["title_full"] || ""}`;
  if (/business\s*cent|technopark|office|hotel|guest\s*house|mall|plaza business/iu.test(text)) return "Commercial";
  if (new RegExp(`town\\s*house|villa|cottage|private house|detached|${B}haus${B}|houses${B}`, "iu").test(text)) return "Houses / townhouses";
  return pyOr(p["kind"], "Apartments");
}

export function normalizeDeveloper(name: string | null | undefined): string | null {
  if (!name) return null;
  const cleaned = pyStrip(name.replace(/\s+/gu, " "));
  return pyOr(get(DEV_ALIASES, name), pyOr(get(DEV_ALIASES, cleaned), name));
}

const LEGAL_FORMS = new RegExp(`${B}(?:LLC|CJSC|OJSC|Ltd\\.?|ООО|ՍՊԸ|ФБ?Ը)${B}`, "giu");
const DEVELOPER_IN_TEXT = /Developer[:\s]+[«"“]?([^»"”\n.;]{3,60})/u;
const LLC_CJSC = new RegExp(`${B}(?:LLC|CJSC)${B}`, "gu");

export function cleanCompany(name: string | null | undefined, description: string | null | undefined = null): string | null {
  let n = stripChars((name || "").replace(/[«»"“”„']/gu, "").replace(LEGAL_FORMS, ""), " ,.-");
  if (len(n) < 3 && description) {
    const m = DEVELOPER_IN_TEXT.exec(description);
    n = m ? pyStrip(m[1]!.replace(LLC_CJSC, "")) : n;
  }
  return normalizeDeveloper(n || null);
}

const LOOKS_ADDRESS = new RegExp(`^(?:region|community|${W}+ region|${W}+ community)${B}`, "iu");
const TITLE_SPLIT = /\s[-–|]\s|- Buy /u;
const ADDRESS_PREFIX = /^(?:[^\n]*?(?:region|community|village)\s+\S+\s*,?\s*)+/iu;

/** Catalogs often name buildings by full address; build a readable name instead. */
export function shortTitle(p: Project): string | null {
  const title = pyStrip(p["title"] || "");
  const addr = pyStrip(p["address"] || "");
  const looksAddress = !!title && ((!!addr && (addr.includes(title) || title.includes(addr))) || LOOKS_ADDRESS.test(title));
  if (title && !looksAddress) return pyStrip(title.split(TITLE_SPLIT)[0]!);
  const street = pyStrip((pyOr(addr, title) as string).replace(ADDRESS_PREFIX, "").split(",")[0]!);
  const dev = cleanCompany(p["developer"]);
  return [dev, street].filter((x) => x).join(" · ") || title || null;
}

/**
 * Persist source URL -> ID for projects a verdict or fix removed. They are absent from HEAD's projects.json,
 * so without this they come back under a fresh ID that their removal verdict no longer matches.
 */
export function rememberDropped(before: Project[], kept: Project[]): void {
  const keep = new Set(kept);
  const known: Dict = existsSync(DROPPED_IDS_FILE) ? readJson(DROPPED_IDS_FILE) : {};
  for (const p of before) {
    if (keep.has(p)) continue;
    for (const s of p["sources"] || []) if (truthy(s["url"])) known[s["url"]] = p["id"];
  }
  writeText(DROPPED_IDS_FILE, pyDumps(known, { ensureAscii: false, indent: 1, sortKeys: true }));
}

/**
 * Every project ID named in a verdict or fix file. New IDs are numbered above these, because verdicts are
 * applied by ID and a reused ID would hand an old project's verdict to a different building.
 */
export function verdictIds(): Set<string> {
  const ids = new Set<string>(Object.keys(projectFixes.load()));
  for (const pattern of [/^.*_verified_.*\.json$/, /^recheck_.*\.json$/]) {
    for (const name of readdirSync(HERE).filter((n) => pattern.test(n))) {
      let rows: unknown;
      try {
        rows = readJson(join(HERE, name));
      } catch {
        continue;
      }
      if (Array.isArray(rows)) for (const v of rows) if (isDict(v) && typeof v["id"] === "string") ids.add(v["id"]);
    }
  }
  return ids;
}

/** The projects of the committed dataset: git HEAD's projects.json, else the last published snapshot. */
function headProjects(): Project[] | null {
  const parse = (text: string): Project[] | null => {
    const projects = JSON.parse(text)?.["projects"];
    return truthy(projects) ? projects : null;
  };
  try {
    const raw = execFileSync("git", ["show", "HEAD:web/data/projects.json"], { cwd: ROOT, maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "ignore"] });
    const data = parse(raw.toString("utf8"));
    if (data) return data;
  } catch { /* not a git checkout: fall back to the snapshot */ }
  const snap = join(HERE, "reports", "projects.prev.json");
  if (existsSync(snap)) {
    try {
      return parse(readFileSync(snap, "utf8"));
    } catch { /* unreadable snapshot */ }
  }
  return null;
}

/**
 * Map known source URLs to canonical project IDs from git HEAD to preserve slug & ID stability.
 *
 * Also returns each HEAD project's merged_ids: once a merge is committed its absorbed URLs map straight to
 * the survivor, so the merge (and its merged_ids, which verdict lookups rely on) would otherwise vanish.
 */
export function loadUrlToId(): [Map<string, string>, Map<string, number>, Map<string, string[]>] {
  const urlToId = new Map<string, string>();
  const mergedById = new Map<string, string[]>();
  for (const p of headProjects() ?? []) {
    const pid = p["id"];
    if (!pid) continue;
    for (const s of p["sources"] || []) if (s["url"]) urlToId.set(s["url"], pid);
    if (p["source_url"]) urlToId.set(p["source_url"], pid);
    if (truthy(p["merged_ids"])) mergedById.set(pid, p["merged_ids"]);
  }
  if (existsSync(DROPPED_IDS_FILE)) for (const [u, id] of Object.entries(readJson(DROPPED_IDS_FILE))) urlToId.set(u, id as string); // beats HEAD: a dropped URL in HEAD resurfaced by mistake
  const maxIdByPrefix = new Map<string, number>();
  for (const pid of [...urlToId.values(), ...verdictIds()]) {
    const m = /^([a-z0-9]+)-(\d+)$/.exec(pid);
    if (m) maxIdByPrefix.set(m[1]!, Math.max(maxIdByPrefix.get(m[1]!) ?? 0, Number(m[2])));
  }
  return [urlToId, maxIdByPrefix, mergedById];
}

export function idPrefix(p: Project): string {
  return String(p["source"] || "x").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** True when the project's ID carries its own source's prefix (not one inherited from a merge). */
export function ownId(p: Project): boolean {
  return p["id"].startsWith(idPrefix(p) + "-");
}

/** Give `p` the next free ID for its source prefix. */
export function reassignId(p: Project, maxIdByPrefix: Map<string, number>): void {
  const prefix = idPrefix(p);
  maxIdByPrefix.set(prefix, (maxIdByPrefix.get(prefix) ?? 1000) + 1);
  p["id"] = `${prefix}-${maxIdByPrefix.get(prefix)}`;
}

/** The project's committed ID for one of its source URLs (the main one first), or null. */
function knownIdFor(p: Project, urlToId: Map<string, string>): string | null {
  let id = urlToId.get(p["source_url"]) ?? null;
  if (!id && truthy(p["alt_source_urls"])) {
    for (const u of p["alt_source_urls"]) {
      if (urlToId.has(u)) {
        id = urlToId.get(u)!;
        break;
      }
    }
  }
  return id;
}

/** The price observations an extras row carries: its per-m² figure, then one per apartment with a price and an area. */
function extraObservations(p: Project, src: unknown): Dict[] {
  const rows = (truthy(p["apartments"]) ? p["apartments"] : []).filter(isDict);
  return [
    observation(src as string, { usd: p["price_min_usd_m2"], amd: p["price_min_amd_m2"], raw: pyOr(p["price_currency_raw"], null) }),
    ...rows.map((r: Dict) => {
      const pf = r["price_from"];
      const raw = typeof pf === "number"
        ? `${truthy(r["rooms"]) ? String(r["rooms"]) + "-room " : ""}apartment from ${pyComma(pf, isFloat(r, "price_from"))} ${r["currency"] || ""} / ${pyStr(r["area_min"], isFloat(r, "area_min"))} m²`
        : null;
      return impliedObservation(src as string, pf, r["area_min"], r["currency"], { raw });
    }),
  ].filter((o): o is Dict => !!o);
}

/** An extras (developer sites, catalogs) row in the dataset's shape. */
export function fromExtra(p: Project, idx: number, rate: number, urlToId: Map<string, string> | null = null, maxIdByPrefix: Map<string, number> | null = null): Project {
  let usd = num(p["price_min_usd_m2"]);
  let amd = num(p["price_min_amd_m2"]);
  if (amd && amd < 20000) [usd, amd] = [usd || amd, null]; // a USD figure placed in the AMD field
  if (usd && usd > 20000) [usd, amd] = [null, amd || usd]; // an AMD figure placed in the USD field
  if (usd && !amd) amd = usd * rate;
  else if (amd && !usd) usd = amd / rate;
  const completion = parseCompletion(p["completion"]);
  const prefix = idPrefix(p);
  let candId = urlToId && urlToId.size ? knownIdFor(p, urlToId) : null;
  if (!candId) {
    if (maxIdByPrefix !== null) {
      const val = (maxIdByPrefix.get(prefix) ?? 1000) + 1;
      maxIdByPrefix.set(prefix, val);
      candId = `${prefix}-${val}`;
    } else candId = `${prefix}-${idx}`;
  }
  const src = sourceName(p["source"]);
  const hasPin = typeof p["lat"] === "number" && typeof p["lng"] === "number";
  return {
    id: candId,
    source: p["source"] ?? null, source_url: p["source_url"] ?? null,
    title: shortTitle(p) || "Untitled project",
    title_full: pyStrip(p["title"] || "") || null,
    developer: cleanCompany(p["developer"], p["description"]),
    region: pyOr(p["city"], null), district: pyOr(p["district"], pyOr(p["city"], null)),
    address: pyOr(p["address"], null), lat: p["lat"] ?? null, lng: p["lng"] ?? null,
    completion, floors: pyOr(p["floors"], null),
    phones: pyOr(p["phones"], []), email: pyOr(p["email"], null),
    website: pyOr(p["website"], pyOr(p["developer_url"], null)), social: pyOr(p["social"], {}),
    images: pyOr(p["images"], []), videos: pyOr(p["videos"], []),
    description: pyOr(p["description"], null),
    kind: p["type"] === "commercial" ? "Commercial" : p["type"] === "mixed" ? "Mixed use" : "Apartments",
    usd_m2_min: usd ? pyRound(usd) : null, usd_m2_max: usd ? pyRound(usd) : null,
    amd_m2_min: amd ? pyRound(amd) : null, amd_m2_max: amd ? pyRound(amd) : null,
    usd_from: null, amd_from: null, min_area_m2: null,
    prices_by_rooms: roomsFromExtra(p["apartments"], rate),
    geo_obs: hasPin ? [{ source: src, lat: p["lat"], lng: p["lng"], address: p["address"] ?? null }] : [],
    price_obs: extraObservations(p, src),
    status_hint: p["status"] ?? null,
    completion_text: typeof p["completion"] === "string" ? p["completion"] : null,
    geo_precision: p["lat"] !== null && p["lat"] !== undefined ? "exact" : null,
    developer_website: pyOr(p["developer_url"], null),
    sources: [{ name: src, url: p["source_url"] ?? null }, ...(truthy(p["alt_source_urls"]) ? p["alt_source_urls"] : [])
      .filter((u: unknown) => typeof u === "string" && u.startsWith("http"))
      .map((u: string) => ({ name: noWww(netloc(u)), url: u }))],
  };
}

// ---------------------------------------------------------------------------------------------- names

const ARMENIAN = /[Ա-և]/u;
const ARMENIAN_G = /[Ա-և]/gu;
const countArmenian = (s: string): number => s.match(ARMENIAN_G)?.length ?? 0;

/** ALL-CAPS Armenian → 'Սենտենս case' (each word capitalized). */
export function sentenceCaseHy(t: string): string {
  if (t !== t.toUpperCase()) return t;
  return t.split(" ").map((w) => {
    const [head = ""] = w;
    return head.toUpperCase() + w.slice(head.length).toLowerCase();
  }).join(" ");
}

export function latinName(t: string): string {
  return translit(t).split(" ").map((w) => {
    const [head = ""] = w;
    return head.toUpperCase() + w.slice(head.length);
  }).join(" ");
}

const TITLE_FRAME = /^\s*բնակելի\s+համալիր\s*[«"]?\s*|[»"]\s*$/giu;
const SUBSTITUTIONS: [RegExp, string][] = [
  [/մասնաշենք(?:եր)?|մսն[․.]?/giu, "bldg"],
  [/բնակելի\s+համալիր/giu, ""],
  [/համալիր/giu, "complex"],
  [/\s(?:և|ԵՎ)\s/gu, " & "],
  [new RegExp(`-?րդ${B}`, "gu"), ""],
];

/** Show Armenian-script names in Latin transliteration, keeping the original as *_am. */
export function latinizeNames(p: Project): void {
  const old = p["title"];
  const title = pyStrip((old || "").replace(TITLE_FRAME, "")) || (old || "");
  if (title !== old && !ARMENIAN.test(title)) [p["title_am"], p["title"]] = [pyOr(p["title_am"], old) ?? null, title];
  if (countArmenian(title) > len(title) / 3) {
    p["title_am"] = pyOr(p["title_am"], sentenceCaseHy(title));
    p["title"] = latinName(title);
  } else if (ARMENIAN.test(title)) {
    p["title_am"] = pyOr(p["title_am"], title);
    let t = title;
    for (const [re, to] of SUBSTITUTIONS) t = t.replace(re, to);
    const words = t.replace(ARMENIAN_G_RUN, (m: string) => (len(m) <= 2 ? translit(m).toUpperCase() : latinName(m)));
    p["title"] = stripChars(words.replace(/\s+/gu, " "), " ·");
  }
  const dev = p["developer"] || "";
  if (countArmenian(dev) > len(dev) / 3) {
    p["developer_am"] = sentenceCaseHy(dev);
    p["developer"] = latinName(dev);
  }
  if (truthy(p["developer"])) p["developer"] = normalizeDeveloper(p["developer"]);
}
const ARMENIAN_G_RUN = /[Ա-և]+/gu;

/** Great-circle distance in metres between two {lat, lng} points. */
export function haversineM(a: Record<string, any>, b: Record<string, any>): number {
  const rad = (x: number): number => x * (Math.PI / 180);
  const [la1, lo1, la2, lo2] = [rad(a["lat"]), rad(a["lng"]), rad(b["lat"]), rad(b["lng"])];
  const s1 = Math.sin((la2 - la1) / 2);
  const s2 = Math.sin((lo2 - lo1) / 2);
  const h = s1 * s1 + Math.cos(la1) * Math.cos(la2) * (s2 * s2);
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
}

const HY_FROM = "աբգդեզէըթժիլխծկհձղճմյնշոչպջռսվտրցւփքօֆ";
const HY_TO = ["a", "b", "g", "d", "e", "z", "e", "y", "t", "zh", "i", "l", "kh", "ts", "k", "h", "dz", "gh", "ch", "m", "y", "n", "sh", "o", "ch", "p", "j", "r", "s", "v", "t", "r", "ts", "v", "p", "k", "o", "f"];
const RU_FROM = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя";
const RU_TO = ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "sch", "", "y", "", "e", "yu", "ya"];
const zip = (from: string, to: string[]): Map<string, string> => new Map([...from].slice(0, to.length).map((ch, i) => [ch, to[i]!]));
const HY = zip(HY_FROM, HY_TO);
const RU = zip(RU_FROM, RU_TO);
export const GENERIC_WORDS = "residential|complex|district|residence|residences|building|buildings|house|new|the|llc|bnakeli|hamalir|zhiloy|kompleks|tower|towers|park";
const GENERIC_RE = new RegExp(`${B}(${GENERIC_WORDS})${B}`, "gu");

/** Armenian and Russian letters to Latin ones, lower-cased. */
export function translit(t: string): string {
  let out = "";
  for (const ch of t.toLowerCase().replaceAll("ու", "u").replaceAll("և", "ev")) out += HY.get(ch) ?? RU.get(ch) ?? ch;
  return out;
}

/** A title reduced to comparable letters: transliterated, generic words and spelling variants removed. */
export function normTitle(t: string | null | undefined): string {
  let s = translit(t || "");
  if (s.includes(" · ")) s = s.split(" · ").at(-1)!;
  s = s.replace(GENERIC_RE, " ");
  s = s.replaceAll("kh", "k").replaceAll("gh", "g").replaceAll("q", "k").replaceAll("ts", "c").replaceAll("y", "i");
  return s.replace(/[^a-z0-9]+/g, "");
}

const HOUSE_NO = new RegExp(`${B}\\p{Nd}{1,3}(?:/\\p{Nd}{1,3})+${B}|${B}\\p{Nd}{1,3}[a-zա-ֆ]?${B}(?=${SP}*(?:$|,|\\)))`, "gu");

export function houseNumbers(p: Project): Set<string> {
  const text = [p["title"], p["address"], p["title_full"]].filter((x) => x).join(" ");
  return new Set(text.toLowerCase().match(HOUSE_NO) ?? []);
}

/**
 * Source URLs that name different projects however alike their titles and places look
 * (scraper/merge_overrides.json entries with "separate"): «Griboyedov Park» is not Komitas Park on Griboyedov.
 */
export function loadSeparations(): Set<string>[] {
  const groups: Dict[] = existsSync(MERGE_OVERRIDES_FILE) ? readJson(MERGE_OVERRIDES_FILE) : [];
  return groups.filter((g) => truthy(g["separate"])).map((g) => new Set<string>(g["separate"]));
}

const SEPARATE = loadSeparations();

export function keptApart(a: Project, b: Project): boolean {
  const [ua, ub] = [a, b].map((x) => new Set<string | null>((x["sources"] || []).map((s: Dict) => s["url"] ?? null)));
  return SEPARATE.some((group) => {
    const both = [...ua!].filter((u) => ub!.has(u) && group.has(u as string));
    return sameKeys(ua!, group) && sameKeys(ub!, group) && !both.length;
  });
}

export function isDuplicate(a: Project, b: Project): boolean {
  if (a["lat"] === null || a["lat"] === undefined || b["lat"] === null || b["lat"] === undefined) return false;
  const d = haversineM(a, b);
  if (d > 5000) return false;
  const [ta, tb] = [normTitle(a["title"]), normTitle(b["title"])];
  const sim = ta && tb ? new SequenceMatcher(null, ta, tb).ratio() : 0;
  const contains = len(ta) >= 5 && len(tb) >= 5 && (tb.includes(ta) || ta.includes(tb));
  const approx = a["geo_precision"] !== "exact" || b["geo_precision"] !== "exact";
  const [na, nb] = [a, b].map((x) => new Set([...houseNumbers(x)].filter((n) => n.includes("/"))));
  const sharedNo = sameKeys(na!, nb!);
  if (na!.size && nb!.size && !sharedNo && sim < 0.9) return false; // different building numbers on the same street
  if (a["source"] && a["source"] === b["source"]) return false; // sources already dedupe themselves
  const areas = ["district", "city"];
  if (areas.includes(a["geo_precision"]) && areas.includes(b["geo_precision"])) {
    return (sim > 0.85 || (contains && sharedNo)) && !keptApart(a, b); // two area centroids say nothing about the site
  }
  const alike = (d < 60 && (sim > 0.5 || contains || !ta || !tb))
    || (d < 400 && (sim > 0.7 || contains || sharedNo))
    || (approx && (sim > 0.85 || (contains && sharedNo)));
  return alike && !keptApart(a, b);
}

export const GENERIC_DESC = /^New apartments in [^.]+\.( Prices from [^.]+\.)?( completion [^.]+\.)?(?=\n?$)/iu;

/** Fold the duplicate record `other` into `base`: sources, observations, and every field `base` lacks. */
export function mergeInto(base: Project, other: Project): void {
  base["sources"].push(...other["sources"]);
  base["price_obs"] = [...(base["price_obs"] || []), ...(other["price_obs"] || [])];
  base["geo_obs"] = [...(base["geo_obs"] || []), ...(other["geo_obs"] || [])];
  const otherDesc = other["description"];
  if (otherDesc && (!base["description"] || GENERIC_DESC.test(base["description"])) && !base["description_site"]) base["description_site"] = otherDesc;
  for (const [k, v] of Object.entries(other)) {
    if (k === "id" || k === "sources") continue;
    if (emptyish(base[k]) && !emptyish(v)) base[k] = v;
  }
  base["images"] = [...new Set([...(base["images"] || []), ...(other["images"] || [])])];
  base["videos"] = [...new Set([...(base["videos"] || []), ...(other["videos"] || [])])];
}

/** Manual re-checks of flagged prices (scraper/price_verified_*.json), keyed by project id. */
export function loadPriceVerifications(): Record<string, Dict> {
  const out: Record<string, Dict> = {};
  for (const [file, stem] of verifiedFiles(/^price_verified_.*\.json$/)) {
    for (const v of rowsOf(file)) if (isDict(v) && truthy(v["id"])) out[v["id"]] = { ...v, _mtime: verifiedFileKey(stem)[0] };
  }
  return out;
}

export function dropWrongMerges(p: Project, v: Dict): void {
  const wrong = new Set<string>((truthy(v["wrong_merge_urls"]) ? v["wrong_merge_urls"] : []).filter((u: unknown) => typeof u === "string"));
  if (!wrong.size) return;
  const hosts = new Set([...wrong].map((u) => noWww(netloc(u))));
  p["sources"] = p["sources"].filter((s: Dict) => !wrong.has(s["url"]));
  const keepHosts = new Set<string>(p["sources"].map((s: Dict) => noWww(netloc(s["url"] || ""))));
  p["price_obs"] = (p["price_obs"] || []).filter((o: Dict) => !(hosts.has(o["source"]) && !keepHosts.has(o["source"])));
}

/**
 * Apply a manual price check. corrected/confirmed with figures replace the current price; "unverifiable"
 * (sold out, on request, stale-only) clears the displayed price and keeps it as last known.
 */
export function applyPriceVerification(p: Project, v: Dict, rate: number): void {
  const verdict = v["verdict"];
  p["price_verification"] = Object.fromEntries(["verdict", "evidence_url", "evidence_text", "notes"].filter((k) => truthy(v[k])).map((k) => [k, v[k]]));
  if (typeof v["sold_out"] === "boolean") p["sold_out"] = v["sold_out"];
  let usd = num(v["usd_m2"]);
  let amd = num(v["amd_m2"]);
  if ((verdict === "corrected" || verdict === "confirmed") && (usd || amd)) {
    usd = usd || amd! / rate;
    amd = amd || usd * rate;
    [p["usd_m2_min"], p["amd_m2_min"]] = [pyRound(usd), pyRound(amd)];
    const usdMax = num(v["usd_m2_max"]);
    if (usdMax && usdMax >= usd) [p["usd_m2_max"], p["amd_m2_max"]] = [pyRound(usdMax), pyRound(usdMax * rate)];
    else if (!p["usd_m2_max"] || p["usd_m2_max"] < p["usd_m2_min"] || p["usd_m2_max"] > p["usd_m2_min"] * 3) [p["usd_m2_max"], p["amd_m2_max"]] = [p["usd_m2_min"], p["amd_m2_min"]];
    p["price_confidence"] = "verified";
    const [total, area] = [num(v["apartment_from_total"]), num(v["apartment_from_area_m2"])];
    if (total) {
      const inUsd = (v["currency_shown"] || "").toUpperCase() === "USD" && total < 20_000_000;
      [p["usd_from"], p["amd_from"]] = inUsd ? [pyRound(total), pyRound(total * rate)] : [pyRound(total / rate), pyRound(total)];
      p["min_area_m2"] = pyOr(area, p["min_area_m2"]) ?? null;
    } else if (verdict === "corrected") p["usd_from"] = p["amd_from"] = null;
  } else if (verdict === "confirmed") {
    p["price_confidence"] = "verified"; // confirmed without restating a figure
  } else if (verdict === "unverifiable") {
    if (truthy(p["usd_m2_min"])) [p["last_known_usd_m2"], p["last_known_amd_m2"]] = [p["usd_m2_min"], p["amd_m2_min"]];
    p["usd_m2_min"] = p["amd_m2_min"] = p["usd_m2_max"] = p["amd_m2_max"] = null;
    p["usd_from"] = p["amd_from"] = null;
    // per-room / per-floor tables came from the same stale listings
    [p["last_known_prices_by_rooms"], p["prices_by_rooms"]] = [pyOr(p["prices_by_rooms"], []), []];
    [p["last_known_prices_by_floor"], p["prices_by_floor"]] = [pyOr(p["prices_by_floor"], []), []];
    p["price_confidence"] = "none";
  }
}

/** Drop starting apartment prices / areas that contradict the reconciled price per m². */
export function sanityCheckNumbers(p: Project): void {
  const notes: string[] = (p["price_flags"] ??= []);
  if (!truthy(p["usd_from"]) && truthy(p["prices_by_rooms"])) {
    let cheapest: Dict | null = null;
    for (const r of p["prices_by_rooms"]) if (truthy(r["usd_from"]) && (cheapest === null || r["usd_from"] < cheapest["usd_from"])) cheapest = r;
    if (cheapest) {
      [p["usd_from"], p["amd_from"]] = [cheapest["usd_from"], cheapest["amd_from"]];
      p["min_area_m2"] = pyOr(p["min_area_m2"], cheapest["area_min"] ?? null);
    }
  }
  if (truthy(p["usd_from"]) && truthy(p["usd_m2_min"])) {
    const impliedArea = p["usd_from"] / p["usd_m2_min"];
    if (!(15 <= impliedArea && impliedArea <= 600)) {
      notes.push(`starting price $${pyComma(p["usd_from"])} implies ${pyRound(impliedArea)} m² — dropped`);
      p["usd_from"] = p["amd_from"] = null;
    }
  }
  if (truthy(p["min_area_m2"]) && !(12 <= p["min_area_m2"] && p["min_area_m2"] <= 1000)) {
    notes.push(`min area ${pyStr(p["min_area_m2"], true)} m² implausible — dropped`);
    p["min_area_m2"] = null;
  }
  const floors = (String(truthy(p["floors"]) ? p["floors"] : "").match(/\d+/g) ?? []).map(Number);
  if (floors.length && Math.max(...floors) > 80) {
    notes.push(`floors '${p["floors"]}' implausible — dropped`);
    p["floors"] = null;
  }
}

/**
 * Record the link audit's verdict on each source (scraper/audit_links.py publishes them).
 *
 * Dead links are kept, not deleted: they are still where a figure came from. They are flagged for the
 * database, and a project whose main link is gone points at a live source instead.
 */
export function applyUrlChecks(projects: Project[]): Record<string, number> {
  const checks = readStatus();
  const alive = (url: string): boolean => (checks.get(url)?.[0] ?? "ok") !== "gone"; // unchecked counts as alive
  const stats: Record<string, number> = {};
  const bump = (k: string): number => (stats[k] = (stats[k] ?? 0) + 1);
  for (const p of projects) {
    for (const s of p["sources"] || []) {
      const [status, reason, checked] = checks.get(s["url"]) ?? ["", "", ""];
      delete s["dead"];
      delete s["checked"];
      delete s["content"];
      if (!status) continue;
      s["checked"] = checked || null;
      if (status === "gone") s["dead"] = reason;
      else if (status === "changed" || status === "unverified") s["content"] = `${status}:${reason}`;
      bump(status);
    }
    if (p["source_url"] && !alive(p["source_url"])) {
      const live = (p["sources"] || []).find((s: Dict) => s["url"] && alive(s["url"]))?.["url"];
      if (live) {
        p["source_url"] = live;
        bump("repointed");
      }
    }
  }
  return stats;
}

/** Attach developer reputation (score, grade, court/news summary) to every project of a named developer. */
export function addReputation(projects: Project[]): void {
  const research = loadResearch();
  const groups = new Map<string, Project[]>();
  for (const p of projects) groups.set(p["developer_group"], [...(groups.get(p["developer_group"]) ?? []), p]);
  for (const [name, members] of groups) {
    if (name === "Unknown developer" || name.endsWith("(developer n/a)")) continue;
    const r = findResearch(research, name, members);
    const rep = scoreDeveloper(members, r);
    (rep as Dict)["research"] = publicResearch(r);
    for (const p of members) p["developer_rep"] = rep;
  }
}

/** Discount vs. median $/m² of OTHER apartment projects in the same district (region fallback). */
export function addBenchmarks(projects: Project[]): void {
  const byDistrict = new Map<unknown, [string, number][]>();
  const byRegion = new Map<unknown, [string, number][]>();
  const push = (m: Map<unknown, [string, number][]>, k: unknown, row: [string, number]): void => void m.set(k, [...(m.get(k) ?? []), row]);
  for (const p of projects) {
    if (truthy(p["usd_m2_min"]) && p["kind"] === "Apartments" && p["price_confidence"] !== "low" && p["price_confidence"] !== "rejected") {
      push(byDistrict, p["district"] ?? null, [p["id"], p["usd_m2_min"]]);
      push(byRegion, p["region"] ?? null, [p["id"], p["usd_m2_min"]]);
    }
  }
  for (const p of projects) {
    const others = (rows: [string, number][] | undefined): number[] => (rows ?? []).filter(([pid]) => pid !== p["id"]).map(([, v]) => v);
    let pool = others(byDistrict.get(p["district"] ?? null));
    let scope = "district";
    if (pool.length < 3) [pool, scope] = [others(byRegion.get(p["region"] ?? null)), "region"];
    if (truthy(p["usd_m2_min"]) && p["kind"] === "Apartments" && pool.length >= 3) {
      const med = median(pool);
      p["bench_usd_m2"] = pyRound(med);
      p["bench_scope"] = scope;
      p["bench_n"] = pool.length;
      p["discount_pct"] = pyRound((med - p["usd_m2_min"]) / med * 100, 1);
    } else {
      p["bench_usd_m2"] = null;
      p["bench_scope"] = null;
      p["bench_n"] = null;
      p["discount_pct"] = null;
    }
  }
}

const DEV_NOISE = new RegExp(`${B}(llc|ltd|cjsc|ojsc|group|construction|development|developments|company|shin|սպը|փբը|ооо)${B}`, "gu");

export function devKey(name: string | null | undefined): string {
  return (name || "").toLowerCase().replace(DEV_NOISE, " ").replace(/[^a-z0-9ա-ֆа-я]+/g, "");
}

export function loadDevelopers(): Record<string, Dict> {
  if (!existsSync(DEVELOPERS)) return {};
  const index: Record<string, Dict> = {};
  for (const d of readJson(DEVELOPERS)) {
    for (const key of new Set([devKey(d["name"]), registrableDomain(d["website"]) || ""])) {
      if (key && len(key) >= 3 && !Object.hasOwn(index, key)) index[key] = d;
    }
  }
  return index;
}

/** Use the developer directory to add contacts/website when a project has none. */
export function fillFromDeveloper(p: Project, devs: Record<string, Dict>): void {
  const d = [devKey(p["developer"]), registrableDomain(p["website"]) || "", registrableDomain(p["developer_website"]) || ""]
    .map((k) => get(devs, k)).find((x) => x);
  if (!truthy(d)) return;
  if (!truthy(p["developer_website"]) && truthy(d["website"])) p["developer_website"] = d["website"];
  if (!truthy(p["phones"]) && truthy(d["phones"])) [p["phones"], p["contacts_via_developer"]] = [d["phones"].slice(0, 4), true];
  if (!truthy(p["email"]) && truthy(d["email"])) [p["email"], p["contacts_via_developer"]] = [d["email"], true];
  for (const k of ["facebook", "instagram"]) if (truthy(d[k])) setDefault(p["social"] ??= {}, k, d[k]);
}

function setDefault(o: Dict, k: string, v: unknown): void {
  if (!Object.hasOwn(o, k)) o[k] = v;
}

/** Fill description/videos/contacts/social from the project's (or developer's) official website. */
export function enrich(p: Project, sites: Dict): void {
  for (const url of [p["website"], p["developer_website"]]) {
    const info = url ? get(sites, (url as string).split("#")[0]!) : undefined;
    if (!truthy(info)) continue;
    const own = url === p["website"];
    const text = [info["text"], info["description"]].find((t) => t && len(t) >= 150);
    if (own && text && (!truthy(p["description"]) || GENERIC_DESC.test(p["description"] || ""))) p["description_site"] = text;
    else if (!own && text && !truthy(p["developer_about"])) p["developer_about"] = text;
    if (own) {
      p["videos"] = [...new Set([...(p["videos"] || []), ...(info["videos"] ?? [])])];
      if (truthy(info["image"]) && !truthy(p["images"])) p["images"] = [info["image"]];
    }
    for (const [k, v] of Object.entries(info["social"] || {})) setDefault(p["social"] ??= {}, k, v);
    if (!truthy(p["phones"]) && truthy(info["phones"])) p["phones"] = info["phones"];
    if (!truthy(p["email"]) && truthy(info["emails"])) p["email"] = info["emails"][0];
  }
}

export const COMPLETENESS: [string, (p: Project) => unknown][] = [
  ["price", (p) => p["usd_m2_min"] || p["usd_from"]],
  ["developer", (p) => !truthy(p["developer_inferred"]) || !String(p["developer_group"] ?? "").endsWith("(developer n/a)")],
  ["contacts", (p) => truthy(p["phones"]) || p["email"]],
  ["website/social", (p) => truthy(p["website"]) || truthy(p["social"])],
  ["completion date", (p) => p["completion"]],
  ["images", (p) => p["images"]],
  ["description", (p) => p["description_site"] || (p["description"] && !GENERIC_DESC.test(p["description"]))],
  ["address", (p) => p["address"]],
  ["floors", (p) => p["floors"]],
  ["precise location", (p) => p["geo_precision"] === "exact" || p["geo_precision"] === "address"],
];

export function scoreCompleteness(p: Project): void {
  const missing = COMPLETENESS.filter(([, test]) => !truthy(test(p))).map(([name]) => name);
  p["info_missing"] = missing;
  p["info_score"] = pyRound(100 * (COMPLETENESS.length - missing.length) / COMPLETENESS.length);
}

// ------------------------------------------------------------------------------------------------ main

interface Counts { added: number; merged: number; skipped: number; geocoded: number }

/** Coordinates for an extras row that has none: geocode its address/town within the province its text names. */
async function geolocate(cand: Project, e: Project): Promise<boolean> {
  const hint = provinceHint([ "address", "city", "district", "description"].map((k) => String(e[k] || "")).join(" "));
  const nameOf = (h: { query?: string }): string => (geocodeDisplay(h) || "").split(",")[0]!;
  const unlike = (a: string, b: string): boolean => new SequenceMatcher(null, normTitle(a), normTitle(b)).ratio() < 0.6;
  let hit = await geocode(cand["address"], e["city"], e["district"], { accept: hint ? (h) => inProvince(h, hint) : null });
  if (hit && (hit.precision === "district" || hit.precision === "city") && !hit.area_fallback && unlike(hit.query.split(",")[0]!, nameOf(hit))) hit = null; // matched a differently named place
  if (!hit && hint) {
    for (const raw of (cand["address"] || "").split(/[,\-–]| համայնք| community/u)) {
      const part = pyStrip(raw);
      if (len(part) < 3 || provinceHint(part)) continue;
      hit = await geocode(null, null, `${part}, ${hint}`, { accept: (h) => inProvince(h, hint) && h.type !== null && PLACE_TYPES.has(h.type) });
      if (hit && unlike(part, nameOf(hit))) hit = null; // Nominatim matched some other place in the province
      if (hit) break;
    }
  }
  if (!hit || (hit.precision === "city" && !truthy(cand["address"]))) return false;
  [cand["lat"], cand["lng"], cand["geo_precision"]] = [hit.lat, hit.lng, hit.precision];
  return true;
}

/** Add each extras row to `projects`, merging it into the duplicate it matches; returns the counts. */
async function mergeExtras(projects: Project[], extras: Project[], rate: number, urlToId: Map<string, string>, maxIdByPrefix: Map<string, number>, knownIds: Set<string>): Promise<Counts & { cands: Project[] }> {
  const counts: Counts = { added: 0, merged: 0, skipped: 0, geocoded: 0 };
  const cands: Project[] = [];
  for (const [i, e] of extras.entries()) {
    const cand = fromExtra(e, i, rate, urlToId, maxIdByPrefix);
    cands.push(cand);
    const override = get(GEO_OVERRIDES, e["source_url"] || "");
    if (truthy(override)) [cand["lat"], cand["lng"], cand["geo_precision"]] = [override["lat"], override["lng"], override["precision"]];
    if (cand["lat"] === null || cand["lng"] === null) {
      if (!(await geolocate(cand, e))) {
        counts.skipped++;
        continue;
      }
      counts.geocoded++;
    }
    if (!(38.8 <= cand["lat"] && cand["lat"] <= 41.35 && 43.4 <= cand["lng"] && cand["lng"] <= 46.7)) {
      counts.skipped++;
      continue;
    }
    const find = (): Project | undefined => projects.find((p) => p["id"] === cand["id"] || isDuplicate(p, cand));
    let dup = find();
    if (dup && dup["id"] === cand["id"] && keptApart(dup, cand)) {
      // the shared ID was inherited from an earlier wrong merge that a "separate" override undoes
      reassignId(ownId(cand) && !ownId(dup) ? dup : cand, maxIdByPrefix);
      dup = find();
    }
    if (dup) {
      adoptKnownId(dup, cand, knownIds, projects);
      mergeInto(dup, cand);
      counts.merged++;
    } else {
      projects.push(cand);
      counts.added++;
    }
  }
  return { ...counts, cands };
}

/** Pin every project: observation consensus, the address's named place, manual location checks, then province/district. */
async function resolveLocations(projects: Project[]): Promise<[Project[], string[]]> {
  for (const p of projects) {
    const c = locationConsensus(p["geo_obs"] || []);
    if (c && (p["geo_obs"] || []).length >= 2) {
      [p["lat"], p["lng"]] = [c.lat, c.lng];
      p["geo_precision"] = "exact";
      [p["geo_spread_m"], p["geo_support"], p["geo_outliers"]] = [c.spread_m, c.support, c.outliers];
    }
  }
  probe.stage("consensus", projects);
  await fixInconsistentLocations(projects);
  probe.stage("relocated", projects);
  const [kept, unlocated] = applyLocationVerifications(projects);
  probe.stage("verified", kept);
  for (const p of kept) {
    const fallback = [p["district"], p["region"]].map((t) => normalizeTown(t)).find((t) => t) ?? null;
    const [province, area] = locate(p["lat"], p["lng"], fallback);
    if (!province) continue;
    [p["source_region"], p["source_district"]] = [p["region"] ?? null, p["district"] ?? null];
    [p["region"], p["district"]] = [province, area || province];
    if (p["district"] && ARMENIAN.test(p["district"])) p["district"] = latinName(p["district"]);
  }
  return [kept, unlocated];
}

/** Names, developer groups, status and stage of every project, then drop the ones a check found are no project. */
function deriveFields(projects: Project[], stageChecks: Record<string, Dict>): Project[] {
  for (const p of projects) {
    p["title"] = p["title"] || p["title_ru"] || p["title_am"] || p["address"] || "Untitled project";
    latinizeNames(p);
    p["kind"] = classifyKind(p);
    [p["developer_group"], p["developer_inferred"]] = inferDeveloper(p);
  }
  const groupSizes = new Map<string, number>();
  for (const p of projects) groupSizes.set(p["developer_group"], (groupSizes.get(p["developer_group"]) ?? 0) + 1);
  for (const p of projects) {
    if (p["developer_inferred"] && groupSizes.get(p["developer_group"]) === 1) p["developer_group"] = `${p["title"]} (developer n/a)`;
  }
  for (const p of projects) {
    const hint = p["status_hint"] ?? null;
    delete p["status_hint"];
    p["status"] = truthy(p["completion"]) ? statusOf(p["completion"]) : pyOr(hint, "unknown");
    p["completion_year"] = truthy(p["completion"]) ? Number(first4(p["completion"])) : null;
    constructionStage(p);
    applyStageVerification(p, stageChecks);
    if (p["stage"] !== "finished" && p["stage"] !== "completed" && truthy(p["completion"])) {
      const d = parseDay(first10(p["completion"]));
      if (d && dayKey(d) <= dayKey(todayDay())) [p["past_delivery_date"], p["completion"], p["completion_year"]] = [p["completion"], null, null];
    }
    if (/company-name|example\.|yourmail|email@/iu.test(p["email"] || "")) p["email"] = null;
    p["social"] = Object.fromEntries(Object.entries(p["social"] || {}).filter(([, v]) => typeof v === "string" && pyStrip(v)).map(([k, v]) => [k, pyStrip(v as string)]));
  }
  const kept = projects.filter((p) => !truthy(p["not_a_project"]));
  rememberDropped(projects, kept);
  return kept;
}

const first4 = (s: string): string => [...s].slice(0, 4).join("");

/** The newest manual price check of a project (by its ID or any merged one); corrected beats confirmed beats unverifiable within a file. */
function newestVerification(p: Project, verified: Record<string, Dict>): Dict | undefined {
  const rank: Record<string, number> = { corrected: 0, confirmed: 1, unverifiable: 2 };
  const found = [p["id"], ...(p["merged_ids"] ?? [])].filter((i) => Object.hasOwn(verified, i)).map((i) => verified[i]!);
  const score = (x: Dict): [string, number] => [x["_mtime"] ?? "", -(typeof x["verdict"] === "string" && Object.hasOwn(rank, x["verdict"]) ? rank[x["verdict"]]! : 3)];
  let best: Dict | undefined;
  for (const x of found) {
    if (best === undefined) best = x;
    else {
      const [a, b] = [score(x), score(best)];
      if (pyCompare(a[0], b[0]) > 0 || (pyCompare(a[0], b[0]) === 0 && a[1] > b[1])) best = x;
    }
  }
  return best;
}

/** Reconcile every project's price observations at `rate`, apply manual price checks, sanity-check the figures. */
function priceProjects(projects: Project[], rate: number): void {
  const verified = loadPriceVerifications();
  for (const p of projects) {
    const v = newestVerification(p, verified);
    if (v) dropWrongMerges(p, v);
    reconcile(p, rate);
    if (v) applyPriceVerification(p, v, rate);
    sanityCheckNumbers(p);
  }
}

export async function main(): Promise<number> {
  const [rate, rateTime] = await rates.amdPerUsd();
  const [urlToId, maxIdByPrefix, headMerged] = loadUrlToId();
  const knownIds = new Set(urlToId.values());
  let projects = (readJson(KP) as Project[]).map((p) => fromKarucapatoxic(p, rate));
  probe.stage("kp", projects);
  const extraFiles = [join(HERE, "extra_sources.json"), ...readdirSync(HERE).filter((n) => /^developer_projects.*\.json$/.test(n)).sort(pyCompare).map((n) => join(HERE, n))];
  const extras: Project[] = extraFiles.filter((f) => existsSync(f)).flatMap((f) => loadJson(f));
  const { cands, ...counts } = await mergeExtras(projects, extras, rate, urlToId, maxIdByPrefix, knownIds);
  probe.stage("extras", cands);
  let manualMerged: number;
  [projects, manualMerged] = applyManualMerges(projects, knownIds);
  probe.stage("merged", projects);
  const liveIds = new Set(projects.map((p) => p["id"]));
  for (const p of projects) {
    const inherited = (headMerged.get(p["id"]) ?? []).filter((i) => !liveIds.has(i));
    if (inherited.length) p["merged_ids"] = [...new Set([...(p["merged_ids"] ?? []), ...inherited])];
  }
  const [located, unlocated] = await resolveLocations(projects);
  probe.stage("located", located);
  const stageChecks = loadStageVerifications();
  // before names, developers and stages are derived, so a corrected developer or date feeds them
  const fixed = projectFixes.apply(located);
  rememberDropped(located, fixed);
  probe.stage("fixed", fixed);
  projects = deriveFields(fixed, stageChecks);
  probe.stage("derived", projects);
  const sites = existsSync(ENRICH) ? readJson(ENRICH) : {};
  const devs = loadDevelopers();
  for (const p of projects) {
    fillFromDeveloper(p, devs);
    enrich(p, sites);
    scoreCompleteness(p);
  }
  probe.stage("enriched", projects);
  priceProjects(projects, rate);
  probe.stage("priced", projects);
  addBenchmarks(projects);
  probe.stage("benchmarked", projects);
  addReputation(projects);
  probe.stage("reputed", projects);
  await addElevations(projects as { lat: number; lng: number }[]);
  probe.stage("elevated", projects);
  const linkStats = new Map<string, number>();
  linkFixes.applyToProjects(projects, { stats: linkStats });
  for (const p of projects) { // a dropped main link gives way to the project's next source
    if (!truthy(p["source_url"])) p["source_url"] = projectFixes.firstSource(p);
  }
  const linkChecks = { ...applyUrlChecks(projects), ...Object.fromEntries([...linkStats].map(([k, v]) => [`fixes_${k}`, v])) };
  const meta = {
    generated: pyToday(), amd_per_usd: pyRound(rate, 2), rate_time: rateTime,
    count: projects.length, extra_added: counts.added, extra_merged: counts.merged, extra_skipped: counts.skipped, geocoded: counts.geocoded,
    manual_merged: manualMerged, unlocated,
    sources: [...new Set<string>(projects.flatMap((p) => (p["sources"] as Dict[]).filter((s) => truthy(s["name"])).map((s) => s["name"])))].sort(pyCompare),
    link_checks: linkChecks,
  };
  probe.stage("final", { meta, projects });
  writeText(OUT, pyDumps({ meta, projects }, { ensureAscii: false }).replaceAll("—", "-"));
  console.error(pyDumps(meta, { indent: 1 }));
  return 0;
}

if (import.meta.main) process.exitCode = await main();
