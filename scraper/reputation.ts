/**
 * Developer reputation score (0–100, grade A–E) from track record, delivery, court records, validation and transparency.
 *
 * Inputs: projects of one developer group (from build_dataset) + optional research record
 * (scraper/developer_reputation_*.json: legal entities, datalex court summary, news issues, positives).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStatus } from "./audit_links.ts";
import { caseIndex, caseUrl } from "./datalex.ts";
import { publicUrl } from "./karg.ts";
import { pyCompare, pyRound, quotePlus, today as pyToday } from "./pycompat.ts";
import { truthy } from "./textutil.ts";

const ROOT = dirname(fileURLToPath(import.meta.url));
export const VALIDATING_SOURCES = new Set(["myhome.am", "acba.am", "evoca.am", "redgroup.am", "redinvest.am", "byblosbankarmenia.am"]);
export const GRADES: [number, string][] = [[80, "A"], [65, "B"], [50, "C"], [35, "D"], [0, "E"]];
export const CONFIDENCE_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 };

type Dict = Record<string, any>;
/** Research records keyed by developer display name and by loose name key. */
export type Research = Map<string, Dict>;

const rank = (confidence: unknown, fallback: number): number =>
  typeof confidence === "string" && Object.hasOwn(CONFIDENCE_RANK, confidence) ? CONFIDENCE_RANK[confidence]! : fallback;

const WORD = "[\\p{L}\\p{N}_]";
const NOISE = new RegExp(`(?<!${WORD})(llc|cjsc|ojsc|ltd|group|grup|construction|development|developer|company|residence|residential complex|ооо|ооо)(?!${WORD})`, "gu");

/** Loose key for matching developer names across batches (case, punctuation, legal forms, '(…)' notes). */
export function researchKey(name: string | null | undefined): string {
  const n = (name || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(NOISE, " ");
  return n.replace(/[^a-z0-9ա-ֆа-я]+/g, "");
}

/** Research records keyed by developer display name and by loose name key (best confidence wins). */
export function loadResearch(): Research {
  const out: Research = new Map();
  for (const f of readdirSync(ROOT).filter((n) => /^developer_reputation_.*\.json$/.test(n)).sort(pyCompare)) {
    let rows: unknown;
    try {
      rows = JSON.parse(readFileSync(join(ROOT, f), "utf8"));
    } catch {
      continue;
    }
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!(typeof r === "object" && r !== null && !Array.isArray(r) && truthy(r["developer"]))) continue;
      for (const key of new Set<string>([r["developer"], researchKey(r["developer"])])) {
        if (key && rank(r["confidence"], 0) >= rank(out.get(key)?.["confidence"], -1)) out.set(key, r);
      }
    }
  }
  return out;
}

/** Research for a developer group: exact name, then loose match on the group or any developer name variant. */
export function findResearch(research: Research, group: string, projects: Dict[]): Dict | null {
  if (research.has(group)) return research.get(group)!;
  const names = new Set<string>([group]);
  for (const field of ["developer", "developer_am"]) for (const p of projects) if (truthy(p[field])) names.add(p[field]);
  for (const n of names) {
    const k = researchKey(n);
    if (k.length >= 4 && research.has(k)) return research.get(k)!;
  }
  return null;
}

/** `date.fromisoformat(s)` as a comparable YYYY-MM-DD string, or null where Python raises ValueError. */
function isoDate(s: string): string | null {
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(s) ?? /^([0-9]{4})([0-9]{2})([0-9]{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return null;
  const leap = mo === 2 && y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = new Date(Date.UTC(2001, mo, 0)).getUTCDate() + (leap ? 1 : 0);
  return d > days ? null : `${m[1]}-${m[2]}-${m[3]}`;
}

function overdue(p: Dict, today: string): boolean {
  if (!truthy(p["completion"])) return false;
  const day = isoDate(String(p["completion"]).slice(0, 10));
  return day !== null && day < today && (p["stage"] === "in progress" || p["stage"] === "just started");
}

/** `int(x or 0)` */
function toInt(v: unknown): number {
  if (!truthy(v)) return 0;
  if (typeof v === "number") return Math.trunc(v);
  if (typeof v === "boolean") return Number(v);
  if (typeof v === "string" && /^\s*[+-]?[0-9]+\s*$/.test(v)) return parseInt(v, 10);
  throw new TypeError(`invalid literal for int(): ${JSON.stringify(v)}`);
}

export interface ScoreOptions {
  /** Day the score is computed for, as YYYY-MM-DD (default: today). */
  today?: string | null;
}

export interface Reputation {
  score: number;
  grade: string;
  data: "full" | "limited";
  components: { track_record: number; delivery: number; legal: number; validation: number; transparency: number };
  flags: string[];
}

/**
 * Compute a transparent reputation score.
 *
 * Components (max points): track record 30, delivery 20, legal 30, validation 10, transparency 10.
 * Legal penalties are scaled by portfolio size (large developers naturally attract more suits).
 * Returns {score, grade, components: {...}, flags: [...], data: "full" | "limited"}.
 */
export function scoreDeveloper(projects: Dict[], research: Dict | null | undefined, { today = null }: ScoreOptions = {}): Reputation {
  const day = today ?? pyToday();
  const year = Number(day.slice(0, 4));
  const r: Dict = truthy(research) ? research! : {};
  const court: Dict = truthy(r["court"]) ? r["court"] : {};
  const flags: string[] = [];
  const n = projects.length;
  const finished = projects.filter((p) => p["stage"] === "finished").length;
  let founded: unknown = r["founded_year"];
  if (!truthy(founded)) {
    const years = (truthy(r["legal_entities"]) ? (r["legal_entities"] as Dict[]) : [])
      .map((e) => e["registered_year"]).filter((y) => Number.isInteger(y));
    founded = years.length ? Math.min(...years) : null;
  }

  const years = Number.isInteger(founded) && 1990 <= (founded as number) && (founded as number) <= year ? Math.max(0, year - (founded as number)) : null;
  const track = Math.min(finished, 10) * 2 + (years !== null ? Math.min(years, 20) / 2 : Math.min(n, 5));
  const stalled = projects.filter((p) => p["stage"] === "stalled").length;
  const late = projects.filter((p) => overdue(p, day)).length;
  const delivery = Math.max(0.0, 20 - 10 * stalled - 4 * late);
  if (stalled) flags.push(`${stalled} stalled project(s)`);
  if (late) flags.push(`${late} project(s) past completion date`);

  const size = Math.sqrt(Math.max(n, 1));
  let legal = truthy(research) ? 30.0 : 15.0; // unknown legal record is neutral, not clean
  const bankrupt = toInt(court["bankruptcy_as_debtor"]);
  const criminal = toInt(court["criminal"]);
  const buyerSuits = toInt(court["respondent_by_individuals"]);
  const otherResp = Math.max(0, toInt(court["respondent"]) - buyerSuits);
  const issues = (truthy(r["news_issues"]) ? r["news_issues"] : []).length;
  if (bankrupt) {
    legal -= 30;
    flags.push(`bankruptcy case(s) as debtor: ${bankrupt}`);
  }
  if (criminal) {
    legal -= Math.min(15, 7 * criminal);
    flags.push(`criminal case(s): ${criminal}`);
  }
  if (buyerSuits) {
    legal -= Math.min(15, (3 * buyerSuits) / size);
    flags.push(`${buyerSuits} lawsuit(s) by individuals`);
  }
  legal -= Math.min(8, (0.5 * otherResp) / size);
  if (issues) {
    legal -= Math.min(15, 5 * issues);
    flags.push(`${issues} negative news item(s)`);
  }
  legal = Math.max(0.0, legal);
  if (!truthy(research)) flags.push("court records not checked yet");

  const validated = projects.some((p) => (truthy(p["sources"]) ? (p["sources"] as Dict[]) : []).some((s) => VALIDATING_SOURCES.has(s["name"])));
  const verifiedPrice = projects.some((p) => p["price_confidence"] === "verified" || p["price_confidence"] === "high");
  const validation = (validated ? 6 : 0) + (verifiedPrice ? 4 : 0);
  let info = 0;
  for (const p of projects) info += truthy(p["info_score"]) ? p["info_score"] : 0;
  const transparency = info / Math.max(n, 1) / 10;

  const total = pyRound(track + delivery + legal + validation + transparency);
  const hasResearch = truthy(research) && (research!["confidence"] === "high" || research!["confidence"] === "medium");
  const grade = GRADES.find(([threshold]) => total >= threshold)![1];
  return {
    score: total, grade, data: hasResearch ? "full" : "limited",
    components: { track_record: pyRound(track, 1), delivery: pyRound(delivery, 1), legal: pyRound(legal, 1),
      validation, transparency: pyRound(transparency, 1) },
    flags,
  };
}

let cases: Record<string, { case_id: any; tab: string }> | null = null;

function caseLink(caseNumber: string | null | undefined, foundUrl: string | null | undefined = null): string | null {
  if (truthy(foundUrl)) return foundUrl!;
  cases ??= caseIndex();
  const hit = Object.hasOwn(cases, caseNumber || "") ? cases[caseNumber || ""] : undefined;
  return hit ? caseUrl(hit.case_id) : null;
}

let linkChecks: unknown = null;

/** Why a link is gone, as the link audit (scraper/audit_links.py) published it; null when it is not. */
export function linkDead(url: string | null | undefined): string | null {
  linkChecks ??= readStatus();
  const checks = linkChecks as Map<string, string[]> | Record<string, string[]>;
  const key = url || "";
  const [status, reason] = (checks instanceof Map ? checks.get(key) : Object.hasOwn(checks, key) ? checks[key] : undefined) ?? ["", "", ""];
  return status === "gone" ? reason! : null;
}

/** Forget the cached case index and link audit (tests that change the underlying files). */
export function resetCaches(): void {
  cases = null;
  linkChecks = null;
}

/**
 * Official state register, which opens a company from a tax id in the URL.
 *
 * karg.am (the mirror the crawl read) now answers 403 to everyone, so it is no longer linked.
 */
export function registerUrl(query: string | null | undefined): string | null {
  return query ? `https://e-register.moj.am/hy/search/companies?query=${quotePlus(query)}` : null;
}

/** Links a user can open to check the record themselves. */
function verifyLinks(developer: string, entities: Dict[]): Dict[] {
  const hy = entities.map((e) => e["name_hy"]).filter((x) => truthy(x));
  const names = hy.length ? hy : [developer];
  const plain = names[0].replaceAll("«", "").replaceAll("»", "");
  return [
    { title: "Datalex court case search", url: "https://datalex.am/?app=AppCaseSearch",
      note: `datalex has no URL for a party search: type «${plain}» into the claimant or respondent field. ` +
        "The case links above open a case directly (the site asks for a captcha first)." },
    { title: "News search (Google)", url: `https://www.google.com/search?q=${quotePlus(`"${developer}" կառուցապատող OR застройщик OR developer`)}&tbm=nws` },
    { title: "Buyer complaints search (Google)", url: `https://www.google.com/search?q=${quotePlus(`"${plain}" դատարան OR բողոք OR жалоба OR суд`)}` },
  ];
}

const list = (v: unknown): Dict[] => (truthy(v) ? (v as Dict[]) : []);
const linked = (items: Dict[]): Dict[] =>
  items.filter((n) => truthy(publicUrl(n["url"]))).map((n) => ({ ...n, url: publicUrl(n["url"]), dead: linkDead(publicUrl(n["url"])) }));

/** Subset of a research record shown in the UI, with source links for every claim. */
export function publicResearch(r: Dict | null | undefined): Dict | null {
  if (!truthy(r)) return null;
  const court: Dict = truthy(r!["court"]) ? r!["court"] : {};
  const entities = list(r!["legal_entities"]);
  const pick = (e: Dict, keys: string[]) => Object.fromEntries(keys.map((k) => [k, e[k] ?? null]));
  return {
    role: r!["role"] ?? null, confidence: r!["confidence"] ?? null, founded_year: r!["founded_year"] ?? null,
    legal_entities: entities.map((e) => ({
      ...pick(e, ["name_hy", "name_en", "tax_id", "form", "registered_year"]),
      // where the record was read, unless that was karg.am, which now refuses every request
      source_url: (e["source_url"] || "").includes("karg.am") ? null : (e["source_url"] ?? null),
      registry_url: registerUrl(e["tax_id"]),
    })).slice(0, 4),
    searched_names: list(r!["searched_names"]).slice(0, 6),
    court: pick(court, ["total", "respondent", "claimant", "respondent_by_individuals", "bankruptcy_as_debtor",
      "criminal", "administrative", "payment_order", "since_2021"]),
    notable_cases: list(court["notable"]).slice(0, 5).map((c) => ({ ...c, url: caseLink(c["case_number"], c["url"]) })),
    verify_links: verifyLinks(r!["developer"] || "", entities),
    news_issues: linked(list(r!["news_issues"]).slice(0, 5)),
    positives: linked(list(r!["positives"]).slice(0, 3)),
    notes: r!["notes"] ?? null,
  };
}
