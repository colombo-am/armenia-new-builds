/**
 * Court-case lookup on datalex.am (Armenian Judicial Information System) by organisation name.
 *
 * Usage:
 *     import { findCases } from "./datalex.ts";
 *     const cases = await findCases(["Կապիտալ Բիլդ", "Capital Build"], { taxId: "00144692" });
 *
 * CLI:
 *     node datalex.ts "Կապիտալ Բիլդ" ["alt name" ...] [--tax 00144692]
 *     node datalex.ts --save-index    # cached case ids -> datalex_cases.json
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { INTERVALS, request } from "./fetch.ts";
import { pyDumps, quotePlus } from "./pycompat.ts";
import { PY_SPACE, pyStrip, truthy } from "./textutil.ts";

export const ENDPOINT = "https://datalex.am/json.php";
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
const HERE = dirname(fileURLToPath(import.meta.url));
export const CACHE_DIR = join(HERE, ".cache_datalex");
export const INDEX_FILE = join(HERE, "datalex_cases.json");
/** Where the cache and the committed index live; tests point this at a temporary directory (module exports can't be stubbed). */
export const paths = { cacheDir: CACHE_DIR, indexFile: INDEX_FILE };
export const MIN_INTERVAL = 1.5;
/** Mutable pause between requests; callers sharing the cache across agents raise `rate.minInterval` (Python assigned `MIN_INTERVAL`). */
export const rate = { minInterval: MIN_INTERVAL };
/** tab -> [grid, caseTypeID] */
export const CASE_TYPES: Record<string, [string, number]> = {
  civil: ["datalex_civ_case_info", 2],
  bankruptcy: ["datalex_bankr_case_info", 3],
  administrative: ["datalex_adm_case_info", 5],
  criminal: ["datalex_crim_case_info", 1],
  payment_order: ["datalex_paym_case_info", 6],
};
export const LEGAL_FORMS = "ՍՊԸ|ՓԲԸ|ԲԲԸ|ԱՁ|ՀԿ|LLC|CJSC|OJSC|ООО|ЗАО|ОАО";

// The pause between requests is enforced here across processes; fetch.ts must not add its own on top.
INTERVALS["datalex.am"] = 0;

const WORD = "[\\p{L}\\p{N}_]";
const LEGAL_RE = new RegExp(`(?<!${WORD})(${LEGAL_FORMS})(?!${WORD})|ՍՊԸ|ՓԲԸ|ԲԲԸ`, "giu");
const NON_WORD_SPACE_HYPHEN = new RegExp(`[^\\p{L}\\p{N}_${PY_SPACE}-]`, "gu");
const SPACE_HYPHEN_RUN = new RegExp(`[${PY_SPACE}-]+`, "gu");
const SPACE_RUN = new RegExp(`[${PY_SPACE}]+`, "gu");

type Row = Record<string, any>;
export interface Case {
  case_number?: unknown;
  tab?: string;
  role?: string;
  claimant?: string;
  respondent?: string;
  claim?: string;
  judge?: unknown;
  filed?: string;
  case_id?: unknown;
  error?: string;
}

const LOCK_STALE_MS = 30_000;

/** Exclusive lock through a file created with O_EXCL (the portable stand-in for `flock`); a crashed holder's file expires. */
async function withLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      closeSync(openSync(lockPath, "wx"));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) unlinkSync(lockPath);
      } catch {
        // the holder released it between our two calls
      }
      await sleep(25 + Math.random() * 50);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // already expired and taken over
    }
  }
}

/** Start requests at least MIN_INTERVAL apart across ALL processes sharing the cache dir (parallel agents share one rate). */
async function throttle(): Promise<void> {
  mkdirSync(paths.cacheDir, { recursive: true });
  const stamp = join(paths.cacheDir, ".rate.lock");
  await withLock(join(paths.cacheDir, ".rate.mutex"), async () => {
    let last = 0;
    try {
      const text = pyStrip(readFileSync(stamp, "utf8"));
      last = text ? Number(text) : 0;
      if (Number.isNaN(last)) last = 0;
    } catch {
      last = 0;
    }
    const wait = rate.minInterval - (Date.now() / 1000 - last);
    if (wait > 0) await sleep(wait * 1000);
    writeFileSync(stamp, String(Date.now() / 1000), "utf8");
  });
}

async function post(org: string, role: string, tab: string, page: number, rows = 100): Promise<any> {
  const [grid, typeId] = CASE_TYPES[tab]!;
  const crit: Row = {};
  for (const k of ["claimant_first_name", "claimant_last_name", "claimant_organization_name", "respondant_first_name",
    "respondant_last_name", "respondant_organization_name", "claim", "court", "datavor_id", "case_number"]) crit[k] = "";
  crit[`${role}_organization_name`] = org;
  Object.assign(crit, { verdict: { value: ["", ""], type: ["2", "2"] }, start_date: { start: "", end: "" },
    hearing_date: { start: "", end: "" }, verdict_date: { start: "", end: "" } });
  const arg = [crit, { _search: false, nd: Date.now(), rows, page: String(page), sidx: "", sord: "asc" }, grid, false];
  const params = { gridSearchDescription: grid, filterParams: [], caseType: tab, caseTypeID: typeId, sortByPrecedent: false,
    showViewCaseIcon: true, showCaseIcons: true, parentModuleID: "Common/ModCaseGrid", moduleID: "Common/ModGrid",
    viewID: "common-mod-grid", currIndex: 0, identName: null, hasError: false, useScrollToErrorField: true };
  const form: [string, string][] = [
    ["appName", "AppCaseSearch"], ["appPage", "default"], ["moduleID", "Common/ModGrid"], ["class", ""], ["function", "getGridDataList"],
    ["name", "Common/ModGrid"], ["type", "modules"], ["dataType", "json"], ["arg", pyDumps(arg, { ensureAscii: false })],
    ["module_params", pyDumps(params)],
  ];
  const body = form.map(([k, v]) => `${quotePlus(k)}=${quotePlus(v)}`).join("&");
  const key = Array.from(`${tab}_${role}_${org}_${page}`.replace(/[^\p{L}\p{N}_]+/gu, "_")).slice(0, 150).join("");
  mkdirSync(paths.cacheDir, { recursive: true });
  const cf = join(paths.cacheDir, `${key}.json`);
  if (existsSync(cf)) return JSON.parse(readFileSync(cf, "utf8"));
  await throttle();
  const text = await request(ENDPOINT, { data: body, timeout: 60, headers: {
    "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "X-Requested-With": "XMLHttpRequest", Referer: "https://datalex.am/?app=AppCaseSearch" } });
  const data = JSON.parse(text);
  writeFileSync(cf, pyDumps(data, { ensureAscii: false }), "utf8");
  return data;
}

/** Direct link that opens a case's details dialog on datalex.am. */
export function caseUrl(caseId: string | number | null | undefined): string | null {
  return truthy(caseId) ? `https://datalex.am/?app=AppCaseSearch&case_id=${caseId}` : null;
}

/**
 * case_number -> {"case_id","tab"} from the committed index file plus every cached search response (no network).
 *
 * The cache is git-ignored, so a fresh checkout resolves case links from the index file alone.
 */
export function caseIndex(): Record<string, { case_id: any; tab: string }> {
  let index: Record<string, { case_id: any; tab: string }>;
  try {
    index = JSON.parse(readFileSync(paths.indexFile, "utf8"));
  } catch {
    index = {};
  }
  let files: string[] = [];
  try {
    files = readdirSync(paths.cacheDir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort();
  } catch {
    files = [];
  }
  for (const name of files) {
    let tab = name.split("_")[0]!;
    if (tab === "payment") tab = "payment_order";
    let rows: Row[];
    try {
      const parsed = JSON.parse(readFileSync(join(paths.cacheDir, name), "utf8"));
      const result = truthy(parsed?.result) ? parsed.result : {};
      rows = truthy(result.data) ? result.data : [];
    } catch {
      continue;
    }
    for (const row of rows) {
      if (truthy(row.case_number) && truthy(row.case_id) && !Object.hasOwn(index, row.case_number)) {
        index[row.case_number] = { case_id: row.case_id, tab };
      }
    }
  }
  return index;
}

/** Write caseIndex() to the index file (sorted, so diffs stay small); returns the number of cases. */
export function saveCaseIndex(): number {
  const index = caseIndex();
  writeFileSync(paths.indexFile, pyDumps(index, { ensureAscii: false, sortKeys: true, indent: 0 }) + "\n", "utf8");
  return Object.keys(index).length;
}

/** Upper-case organisation name without quotes, legal-form suffixes or punctuation (Armenian/Latin/Cyrillic). */
export function normalizeOrg(name: string | null | undefined): string {
  let n = (name || "").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
  n = n.replace(/[«»"“”„'<>()]/gu, " ");
  n = n.replace(LEGAL_RE, " ");
  n = n.replace(NON_WORD_SPACE_HYPHEN, " ");
  return pyStrip(n.replace(SPACE_HYPHEN_RUN, " ")).toUpperCase();
}

function partyMatches(party: string, targets: Set<string>): boolean {
  const p = normalizeOrg(party);
  if (!p) return false;
  for (const t of targets) {
    if (p === t) return true;
    if ([...t].length >= 6 && (p.startsWith(`${t} `) || p.endsWith(` ${t}`) || p.includes(` ${t} `))) return true;
  }
  return false;
}

const unangle = (s: string) => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">");
const or = (a: unknown, b: unknown) => (truthy(a) ? a : b);

export interface FindCasesOptions {
  taxId?: string | null;
  tabs?: string[] | null;
  maxPages?: number;
}

/**
 * All datalex cases where the organisation is a respondent or claimant.
 *
 * Datalex search is fuzzy (word match), so results are filtered to parties whose normalised name equals
 * one of `names`, or whose claim text mentions `taxId` (ՀՎՀՀ) when given.
 *
 * Returns list of {case_number, tab, role, claimant, respondent, claim, judge, filed, case_id}, plus
 * {error} entries for searches that failed.
 */
export async function findCases(names: string[], { taxId = null, tabs = null, maxPages = 5 }: FindCasesOptions = {}): Promise<Case[]> {
  const targets = new Set(names.map(normalizeOrg).filter((n) => n));
  const out: Case[] = [];
  const seen = new Set<string>();
  for (const tab of truthy(tabs) ? tabs! : Object.keys(CASE_TYPES)) {
    for (const name of names) {
      for (const role of ["respondant", "claimant"]) {
        let page = 1;
        let pages = 1;
        while (page <= Math.min(pages, maxPages)) {
          let res: Row;
          try {
            const data = await post(name, role, tab, page);
            res = or(data?.result, {}) as Row;
          } catch (e) {
            out.push({ error: `${tab}/${role}/${name}: ${(e as Error).message}` });
            break;
          }
          pages = parseInt(String(or(res.totalPages, 1)), 10);
          for (const row of (or(res.data, []) as Row[])) {
            const party = String(or(row[`${role}_full_name`], or(row[`${role}_name`], "")));
            const claim = String(or(row.claim, ""));
            if (!(partyMatches(party, targets) || (truthy(taxId) && claim.includes(taxId!)))) continue;
            const key = `${JSON.stringify(row.case_number ?? null)}\u0000${tab}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
              case_number: row.case_number ?? null, tab, role: role === "respondant" ? "respondent" : "claimant",
              claimant: unangle(String(or(row.claimant_full_name, or(row.claimant_name, "")))),
              respondent: unangle(String(or(row.respondant_full_name, or(row.respondant_name, "")))),
              claim: Array.from(unangle(claim).replace(SPACE_RUN, " ")).slice(0, 400).join(""),
              judge: row.judge_name ?? null, filed: Array.from(String(or(row.creation_datetime, ""))).slice(0, 10).join(""),
              case_id: row.case_id ?? null,
            });
          }
          page += 1;
        }
      }
    }
  }
  return out;
}

async function main(args: string[]): Promise<number> {
  if (args.length === 1 && args[0] === "--save-index") {
    console.log(`${basename(paths.indexFile)}: ${saveCaseIndex()} cases`);
    return 0;
  }
  let tax: string | null = null;
  const i = args.indexOf("--tax");
  if (i >= 0) {
    tax = args[i + 1] ?? null;
    args = [...args.slice(0, i), ...args.slice(i + 2)];
  }
  if (!args.length) {
    console.log("usage: node datalex.ts <name> [alt name ...] [--tax 00144692] | --save-index");
    return 1;
  }
  const cases = await findCases(args, { taxId: tax });
  console.log(pyDumps(cases, { ensureAscii: false, indent: 1 }));
  console.error(`${cases.filter((c) => !("error" in c)).length} cases`);
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
