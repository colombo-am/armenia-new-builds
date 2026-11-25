/**
 * Ownership connections between developers and constructors.
 *
 * Crawls the public registry mirror (karg.am → e-register.moj.am and its beneficial-owner register)
 * for every developer in the dataset, follows each founder to the other companies that person holds,
 * and looks up bankruptcy cases on datalex.am. The result is a graph — developers, their legal
 * entities and the people behind them — written to `web/data/connections.json` for the analytics
 * page. Every node and edge carries the links it was built from.
 *
 * Usage:
 *     node scraper/connections.ts crawl [--limit N] [--workers 4] [--skip-datalex]
 *     node scraper/connections.ts build
 *     node scraper/connections.ts status
 *
 * Files:
 *     scraper/connections_raw.json      crawl output (registry cards, people, court cases)
 *     scraper/connections_manual.json   hand-checked corrections: confirmed bankruptcies, bad matches
 *     web/data/connections.json         the graph the site loads
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { caseUrl, findCases, normalizeOrg } from "./datalex.ts";
import { searchUrl as registerSearchUrl } from "./eregister.ts";
import { writeText } from "./fetch.ts";
import * as karg from "./karg.ts";
import { mapPool } from "./karucapatoxic.ts";
import * as linkFixes from "./link_fixes.ts";
import { pyCompare, pyDumps, quote, today } from "./pycompat.ts";
import { SPELLING, findOwner, ownerHistory, samePerson, translateSpelling } from "./register_owners.ts";
import { PY_SPACE, isoDay, pyStrip, truthy } from "./textutil.ts";

/** Loose JSON, as the crawl and the dataset are. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = dirname(HERE);
export const PROJECTS = join(ROOT, "web", "data", "projects.json");
export const RAW = join(HERE, "connections_raw.json");
export const MANUAL = join(HERE, "connections_manual.json");
export const NOTICES = join(HERE, "azdarar_notices.json");
export const REGISTER = join(HERE, "eregister.json");
export const FAMILY = join(HERE, "family_ties.json");
export const OUT = join(ROOT, "web", "data", "connections.json");
/** Locations that tests and parity runs point elsewhere (module exports can't be reassigned). */
export const paths = { projects: PROJECTS, raw: RAW, manual: MANUAL, notices: NOTICES, register: REGISTER, family: FAMILY, out: OUT };

const WORD = "[\\p{L}\\p{N}_]";
const BEFORE = `(?<!${WORD})`;
const AFTER = `(?!${WORD})`;
const S = `[${PY_SPACE}]`;

export const BUILD_NACE = /F4[123]|շինարար|Շինարար|ՇԻՆԱՐԱՐ|անշարժ գույք|ԱՆՇԱՐԺ ԳՈՒՅՔ|նախագծ/iu;
export const NOISE_ADDRESS = new RegExp(`^${S}*(ԵՐԵՎԱՆ|YEREVAN)?${S}*$`, "u");
const LEGAL_FORMS = "ՍՊԸ|ՓԲԸ|ԲԲԸ|Ս/Կ|ՀԿ|ԱՁ"; // the register prints the form after the quoted name
const LEGAL_FORM_END = new RegExp(`${S}+(${LEGAL_FORMS})(?=\\n?$)`, "u");
const COMPANY_NAME = /ՍՊԸ|ՓԲԸ|ԲԲԸ|LLC|CJSC|OJSC|ООО|ЗАО/iu;

/** Python `float` printed by `str()`: karg.am shares are always floats, so 20 reads "20.0". */
function floatStr(x: number): string {
  return Number.isInteger(x) ? `${x}.0` : String(x);
}

/** Python's `{x:g}`: six significant digits, no trailing zeros. */
export function formatG(x: number): string {
  if (x === 0) return "0";
  const exp = Number(x.toExponential(5).split("e")[1]);
  if (exp < -4 || exp >= 6) {
    const [mant, e] = x.toExponential(5).split("e") as [string, string];
    const digits = mant.includes(".") ? mant.replace(/0+$/, "").replace(/\.$/, "") : mant;
    const n = Number(e);
    return `${digits}e${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}`;
  }
  const fixed = x.toPrecision(6);
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

/** `JSON.parse` that keeps the file's key order for the named top-level objects (as Maps): JS lists integer-like keys first. */
export function parseOrdered(text: string, mapKeys: ReadonlySet<string> = new Set(["companies", "people", "bankruptcy"])): Rec {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\r\n".includes(text[i]!)) i++;
  };
  const str = (): string => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    return JSON.parse(text.slice(start, ++i)) as string;
  };
  const value = (depth: number, asMap: boolean): unknown => {
    ws();
    const c = text[i]!;
    if (c === "{") {
      i++;
      const out = new Map<string, unknown>();
      ws();
      if (text[i] === "}") i++;
      else {
        for (;;) {
          ws();
          const key = str();
          ws();
          i++; // ":"
          out.set(key, value(depth + 1, depth === 0 && mapKeys.has(key)));
          ws();
          if (text[i++] === "}") break;
        }
      }
      return asMap ? out : Object.fromEntries(out);
    }
    if (c === "[") {
      i++;
      const out: unknown[] = [];
      ws();
      if (text[i] === "]") i++;
      else {
        for (;;) {
          out.push(value(depth + 1, false));
          ws();
          if (text[i++] === "]") break;
        }
      }
      return out;
    }
    if (c === '"') return str();
    const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 40));
    if (!m) throw new SyntaxError(`unexpected token at ${i}`);
    i += m[0].length;
    return JSON.parse(m[0]);
  };
  const doc = value(0, false);
  return doc as Rec;
}

const readOrdered = (path: string): Rec => parseOrdered(readFileSync(path, "utf8"));
const orEmpty = (v: unknown): Rec => (truthy(v) ? (v as Rec) : {});
const orList = (v: unknown): any[] => (truthy(v) ? (v as any[]) : []);
const lookup = (o: Rec | null | undefined, key: string): any => (o && Object.hasOwn(o, key) ? o[key] : undefined);
const sorted = (xs: Iterable<string>): string[] => [...xs].sort(pyCompare);
const out = (...args: unknown[]) => console.error(...args);

// ---------------------------------------------------------------- names
/** Company-name key: no quotes, legal form, punctuation or case (Armenian, Latin, Cyrillic). */
export function norm(name: string | null | undefined): string {
  return normalizeOrg((name || "").replace(/\([^)]*\)/g, " "));
}

const ADDR_NOISE = new RegExp(`${BEFORE}(ԹԱՂԱՄԱՍ|ՓՈՂՈՑ|ՊՈՂՈՏԱ|ՓՈՂ|ՊՈՂ|ՓՈՂՈՑԻ|ՇԵՆՔ|ՏԱՐԱԾՔ|ԳՐԱՍԵՆՅԱԿ|ԲՆԱԿԱՐԱՆ|ԲՆ|Փ|Պ|ՓՄ|ՆՐԲ|ՆՐԲԱՆՑՔ|ԽՃ|ՇԱՐՔ)${AFTER}\\.?`, "gu");
const ADDR_ABBR: Record<string, string> = { "Վ": "ՎԵՐԻՆ", "Ն": "ՆԵՐՔԻՆ", "Գ": "ԳԼԽԱՎՈՐ" };
const ADDR_ABBR_RE = new RegExp(`${BEFORE}([ՎՆԳ])${S}*\\.${S}*(?=[Ա-Ֆ])`, "gu");
const ADDR_CHARS = new RegExp(`[^\\p{L}\\p{N}_${PY_SPACE}./-]+`, "gu");
const SPACE_RUN = new RegExp(`${S}+`, "gu");

/** Legal-address key: upper case, abbreviations expanded, street-type words and flat numbers dropped. */
export function normAddress(a: string | null | undefined): string {
  let s = (a || "").toUpperCase().replace(ADDR_CHARS, " ");
  s = s.replace(ADDR_ABBR_RE, (_m, g: string) => ADDR_ABBR[g] + " ");
  s = s.replace(ADDR_NOISE, " ");
  return pyStrip(s.replace(SPACE_RUN, " "));
}

const isUpper = (s: string) => s === s.toUpperCase() && s !== s.toLowerCase();
const capitalize = (w: string) => {
  const [first = "", ...rest] = Array.from(w);
  return first.toUpperCase() + rest.join("").toLowerCase();
};

/** People come from the register in mixed case — show ԳՐԻԳՈՐ ՏԻԳՐԱՆՅԱՆ as Գրիգոր Տիգրանյան. */
export function displayName(name: string | null | undefined): string {
  const n = pyStrip(name || "");
  return isUpper(n) ? n.split(SPACE_RUN).filter(Boolean).map((w) => (isUpper(w) ? capitalize(w) : w)).join(" ") : n;
}

/** Comparison key for a person's name, tolerant of the usual Armenian spelling variants. */
export function personKey(name: string | null | undefined): string {
  return norm(translateSpelling(name || ""));
}

/** Last token of a person's name, upper-cased — Armenian registers print «Անուն Ազգանուն». */
export function surname(name: string | null | undefined): string {
  const parts = pyStrip(name || "").split(SPACE_RUN).filter(Boolean);
  return parts.length ? parts[parts.length - 1]!.toUpperCase() : "";
}

/** A founder row is a person when it is not an obvious company name. */
export function isPerson(name: string | null | undefined): boolean {
  const n = pyStrip(name || "");
  return n !== "" && !COMPANY_NAME.test(n);
}

/**
 * The bulletin notices that name the company (scraper/azdarar.ts collects them), each linked
 * directly. A search link would open whatever the bulletin's fuzzy search returns, so none is given.
 */
export function noticeLinks(checked: Rec | null | undefined): Rec[] {
  return orList(orEmpty(checked)["notices"]).slice(0, 5).filter((n) => truthy(n["url"])).map((n) => (
    { title: `azdarar.am — ${n["title"]}`, url: n["url"], note: n["published"] ?? null, kind: "notice", of: n["title"] }));
}

/** What the state register says about a company today, in the graph's field names. */
export function registerFields(record: Rec | null | undefined): Rec {
  if (!record || Object.hasOwn(record, "error") || !truthy(record["name"])) return {};
  const name: string = record["name"];
  const quoted = /«([^\n]+?)»/.exec(name);
  return {
    name: quoted ? quoted[1] : name.replace(LEGAL_FORM_END, ""),
    status: truthy(record["active"]) ? "active" : "inactive",
    address: record["address"] ?? null,
    registered: isoDay(record["registered"]),
  };
}

/**
 * Fields of an owner edge: the share and the declaration that names the owner, or — when the
 * register has no declaration to check against — the mirror's share, marked as unconfirmed.
 */
export function ownership(owner: Rec | null | undefined, mirrorShare: number | null | undefined = null): Rec {
  if (!owner) return { label: truthy(mirrorShare) ? `${floatStr(mirrorShare!)}%` : "founder", unconfirmed: true };
  const share = owner["share"];
  return { label: truthy(share) ? `${formatG(share)}%` : "founder", evidence: owner["declaration"],
    current: owner["current"], declared: owner["declared"], until: owner["until"] };
}

/** The company's page in the register, its latest owner declaration and the notices naming it. */
export function companySources(tax: string, record: Rec | null | undefined, checked: Rec | null | undefined): Rec[] {
  const rec = record && !Object.hasOwn(record, "error") ? record : {};
  const sources: Rec[] = [{ title: "Company in the state register", url: truthy(rec["url"]) ? rec["url"] : registerSearchUrl(tax), kind: "register" }];
  const latest = orList(rec["declarations"]).find((d) => truthy(d["owners"]));
  if (latest) sources.push({ title: "Latest beneficial-owner declaration", url: latest["url"], note: latest["approved"] ?? null, kind: "declaration_latest" });
  return [...sources, ...noticeLinks(checked)];
}

/**
 * A case number opens that case; without one the reader has to type the party into the form.
 *
 * datalex has no URL for a party search — its search posts to json.php (that is how scraper/
 * datalex.ts collects the cases) — but ?case_id= and ?case_number= both open a case directly.
 */
export function datalexSearchUrl(caseNumber: string | null | undefined = null): string {
  return truthy(caseNumber) ? `https://datalex.am/?app=AppCaseSearch&case_number=${quote(caseNumber!)}` : "https://datalex.am/?app=AppCaseSearch";
}

// ---------------------------------------------------------------- dataset side
/** Developer groups from the built dataset, with their researched legal entities. */
export function developers(): Rec[] {
  const projects: Rec[] = JSON.parse(readFileSync(paths.projects, "utf8"))["projects"];
  const groups = new Map<string, Rec>();
  for (const p of projects) {
    const g = truthy(p["developer_group"]) ? p["developer_group"] : p["developer"];
    if (!truthy(g) || ["unknown developer", "unknown"].includes(pyStrip(g).toLowerCase())) continue;
    let d = groups.get(g);
    if (!d) {
      groups.set(g, d = { group: g, slug: p["developer_slug"] ?? null, projects: 0, names: new Set<string>(), entities: [], grade: null,
        score: null, role: null, project_ids: [], verify_links: [], cases: [] });
    }
    d["projects"] += 1;
    d["project_ids"].push(p["id"]);
    for (const key of ["developer", "developer_am"]) if (truthy(p[key])) d["names"].add(p[key]);
    const rep = orEmpty(p["developer_rep"]);
    if (truthy(rep["grade"]) && !truthy(d["grade"])) [d["grade"], d["score"]] = [rep["grade"], rep["score"] ?? null];
    const r = orEmpty(rep["research"]);
    if (truthy(r) && !truthy(d["entities"])) {
      d["role"] = r["role"] ?? null;
      d["verify_links"] = orList(r["verify_links"]).filter((l) => truthy(l["url"])).slice(0, 4);
      d["cases"] = orList(r["notable_cases"]).filter((c) => truthy(c["case_number"])).slice(0, 6);
      for (const n of orList(r["searched_names"])) if (truthy(n)) d["names"].add(n);
      d["entities"] = orList(r["legal_entities"]).filter((e) => truthy(e["name_hy"]) || truthy(e["name_en"]));
      d["court"] = truthy(r["court"]) ? r["court"] : {};
    }
  }
  for (const d of groups.values()) {
    d["names"] = sorted(d["names"]);
    d["project_ids"] = d["project_ids"].slice(0, 50);
  }
  return [...groups.values()].sort((a, b) => b["projects"] - a["projects"]);
}

// ---------------------------------------------------------------- resolving
/** Best registry hit for a name: exact name match, construction activity and active status first. */
export function pick(hits: Rec[], want: string): Rec | null {
  const exact = hits.filter((h) => norm(h["name"]) === want);
  if (!exact.length) return null;
  const rank = (h: Rec) => [BUILD_NACE.test(h["nace"] || "") ? 0 : 1, h["status"] !== "active" ? 1 : 0] as const;
  exact.sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1]);
  return { ...exact[0], ambiguous: exact.slice(1).map((h) => h["tax_id"]) };
}

/** Registry company for one researched legal entity: by tax id when known, else by exact name. */
export async function resolveEntity(entity: Rec): Promise<Rec> {
  const res: Rec = { name_hy: entity["name_hy"] ?? null, name_en: entity["name_en"] ?? null, tax_id: entity["tax_id"] ?? null,
    evidence_url: entity["source_url"] ?? null, match: null };
  if (truthy(entity["tax_id"])) {
    res["match"] = "tax_id";
    return res;
  }
  for (const name of [entity["name_hy"], entity["name_en"]]) {
    const want = norm(name);
    if ([...want].length < 4) continue;
    const query = pyStrip((name as string).replace(/\([^)]*\)/g, " ").replace(/[«»"]/g, " "));
    const hit = pick(await karg.search(query), want);
    if (hit) {
      Object.assign(res, { tax_id: hit["tax_id"], match: "name", matched_name: hit["name"], query, ambiguous: truthy(hit["ambiguous"]) ? hit["ambiguous"] : [] });
      return res;
    }
    res["query"] = query;
  }
  res["search_url"] = karg.searchUrl(truthy(res["query"]) ? res["query"] : (entity["name_hy"] || ""));
  return res;
}

// ---------------------------------------------------------------- crawl
const bankruptcyCases = async (names: string[]): Promise<Rec[]> => (await findCases(names, { tabs: ["bankruptcy"], maxPages: 2 })).filter((c) => !("error" in c));

export interface CrawlOptions {
  limit?: number | null;
  workers?: number;
  skipDatalex?: boolean;
  /** also fetch full cards for the owners' other companies */
  deep?: boolean;
}

export async function crawl({ limit = null, workers = 4, skipDatalex = false, deep = false }: CrawlOptions = {}): Promise<Rec> {
  let devs = developers();
  if (limit) devs = devs.slice(0, limit);
  out(`resolving legal entities of ${devs.length} developers…`);
  for (const d of devs) d["resolved"] = await mapPool(d["entities"] as Rec[], workers, resolveEntity);

  const taxIds = sorted(new Set(devs.flatMap((d) => (d["resolved"] as Rec[]).filter((r) => truthy(r["tax_id"])).map((r) => r["tax_id"] as string))));
  out(`fetching ${taxIds.length} company cards…`);
  const cards = await mapPool(taxIds, workers, (t) => karg.company(t));
  const companies = new Map<string, Rec>();
  for (const c of cards) if (c) companies.set(c.tax_id, c);

  const keys = sorted(new Set([...companies.values()].flatMap((c) => c["founders"].map((f: Rec) => f["key"] as string))));
  out(`fetching ${keys.length} founder pages…`);
  const pages = await mapPool(keys, workers, (k) => karg.founder(k));
  const people = new Map<string, Rec>();
  for (const p of pages) if (p) people.set(p.key, p);

  // Second hop: the other companies those people hold. Their registry row on the owner page already
  // carries name, status, address and registration date, so a full card is only fetched with --deep.
  const more = sorted(new Set([...people.values()].flatMap((p) => p["companies"].map((c: Rec) => c["tax_id"] as string)).filter((t) => !companies.has(t))));
  if (deep) {
    out(`fetching ${more.length} companies of the same owners…`);
    for (const c of await mapPool(more, workers, (t) => karg.company(t))) if (c) companies.set(c.tax_id, c);
  } else {
    out(`${more.length} companies of the same owners taken from the owner pages`);
    for (const p of people.values()) {
      for (const c of p["companies"] as Rec[]) {
        if (!companies.has(c["tax_id"])) {
          companies.set(c["tax_id"], { tax_id: c["tax_id"], name: c["name"], status: c["status"] ?? null, address: c["address"] ?? null,
            registered: c["registered"] ?? null, founders: [], url: c["url"], partial: true, source: karg.SOURCE_NOTE });
        }
      }
    }
  }

  // keep what earlier runs already searched (including the wider `bankruptcy` pass) — those answers
  // are cached anyway, and re-crawling should never lose coverage
  const bankruptcy: Map<string, Rec[]> = existsSync(paths.raw) ? (readOrdered(paths.raw)["bankruptcy"] ?? new Map()) : new Map();
  if (!skipDatalex) {
    const targets = new Map<string, string[]>();
    for (const d of devs) {
      for (const r of d["resolved"] as Rec[]) {
        const c = companies.get(r["tax_id"] || "");
        const names = new Set([r["name_hy"], r["matched_name"], c && c["name"]].filter((n) => truthy(n)) as string[]);
        if (names.size) targets.set(r["tax_id"] || norm(r["name_hy"]), sorted(names));
      }
    }
    out(`datalex bankruptcy search for ${targets.size} companies…`);
    const results = await mapPool([...targets], Math.min(workers, 3), async ([key, names]): Promise<[string, Rec[]]> => {
      try {
        return [key, await bankruptcyCases(names)];
      } catch (e) {
        out(`datalex ${key}: ${(e as Error).message}`);
        return [key, []];
      }
    });
    for (const [key, rows] of results) bankruptcy.set(key, rows);
  }

  const raw = { generated: today(), developers: devs, companies, people, bankruptcy };
  writeText(paths.raw, pyDumps(raw, { ensureAscii: false }));
  const cases = [...bankruptcy.values()].reduce((n, v) => n + v.length, 0);
  out(`connections_raw.json: ${devs.length} developers, ${companies.size} companies, ${people.size} people, ${cases} bankruptcy cases`);
  return raw;
}

/**
 * Search datalex for bankruptcy cases of every company in the crawl that has not been searched yet.
 *
 * The crawl itself only searches the developers' own entities; this extends the same search to the other
 * companies their owners hold, so a bankrupt sister company is flagged too.
 */
export async function bankruptcyPass(workers: number, limit: number | null = null): Promise<void> {
  const raw = readOrdered(paths.raw);
  if (!raw["bankruptcy"]) raw["bankruptcy"] = new Map();
  const known: Map<string, Rec[]> = raw["bankruptcy"];
  let todo: [string, string[]][] = [...(raw["companies"] as Map<string, Rec>)].filter(([tax, c]) => !known.has(tax) && truthy(c["name"])).map(([tax, c]) => [tax, [c["name"]]]);
  todo = limit ? todo.slice(0, limit) : todo;
  out(`datalex bankruptcy search for ${todo.length} more companies…`);
  const results = await mapPool(todo, Math.min(workers, 3), async ([key, names]): Promise<[string, Rec[] | null]> => {
    try {
      return [key, await bankruptcyCases(names)];
    } catch (e) {
      out(`datalex ${key}: ${(e as Error).message}`);
      return [key, null];
    }
  });
  let done = 0;
  for (const [key, rows] of results) {
    if (rows !== null) {
      known.set(key, rows);
      done++;
    }
  }
  writeText(paths.raw, pyDumps(raw, { ensureAscii: false }));
  out(`${done} companies searched, ${[...known.values()].filter((v) => truthy(v)).length} with bankruptcy cases`);
}

// ---------------------------------------------------------------- bankruptcy
/**
 * Classify a company's bankruptcy exposure from its datalex cases and registry status.
 *
 * self_declared  the company itself filed for bankruptcy (it is the claimant against itself)
 * declared       a bankruptcy case against it and the company is no longer active in the register,
 *                or a hand-checked confirmation in connections_manual.json
 * case           a bankruptcy case is pending against it
 * creditor cases (the company suing someone else's estate) are kept but never flagged.
 */
export function bankruptcyStatus(company: Rec, cases: Rec[], manual: Rec, notice: Rec | null | undefined = null): Rec | null {
  const me = new Set([norm(company["name"]), ...orList(company["aliases"]).map(norm)]);
  me.delete("");
  const own: Rec[] = [];
  const against: Rec[] = [];
  const creditor: Rec[] = [];
  for (const c of cases) {
    const clm = norm(c["claimant"]);
    const res = norm(c["respondent"]);
    const row = { case_number: c["case_number"] ?? null, claimant: c["claimant"] ?? null, respondent: c["respondent"] ?? null,
      filed: truthy(c["filed"]) ? c["filed"] : null, url: caseUrl(c["case_id"]) };
    if (me.has(res) && me.has(clm)) own.push(row);
    else if (me.has(res)) against.push(row);
    else if (me.has(clm)) creditor.push(row);
  }
  const fix = orEmpty(lookup(manual, truthy(company["tax_id"]) ? company["tax_id"] : ""));
  let status: string | null = null;
  if (own.length) status = "self_declared";
  else if (against.length) status = company["status"] === "inactive" ? "declared" : "case";
  const verdict = orEmpty(notice)["verdict"];
  if (truthy(verdict)) status = verdict["status"]; // an official notice outranks anything inferred
  if (truthy(fix["status"])) status = fix["status"];
  if (!status) return null;
  const bases: Record<string, string> = {
    self_declared: "the company is the claimant in a bankruptcy case against itself",
    declared: "a bankruptcy case against the company, and the register no longer shows it as active",
    case: "a bankruptcy case against the company is pending; the register still shows it as active",
  };
  let basis = bases[status]!;
  if (truthy(verdict)) basis = `azdarar.am notice: ${verdict["notice"]["title"]}`;
  if (truthy(fix["source_url"])) basis = truthy(fix["note"]) ? fix["note"] : "confirmed by hand against the source linked below";
  const mine = [...own, ...against];
  return {
    status,
    basis,
    notice: truthy(verdict) ? verdict["notice"] : null,
    cases: mine.slice(0, 8),
    creditor_cases: creditor.slice(0, 5),
    confirmed_by: truthy(fix["source_url"]) ? fix["source_url"] : (truthy(verdict) ? verdict["notice"]["url"] : null),
    note: fix["note"] ?? null,
    sources: [
      ...mine.slice(0, 3).filter((c) => truthy(c["case_number"])).map((c) => (
        { title: `datalex.am — case ${c["case_number"]}`, url: truthy(c["url"]) ? c["url"] : datalexSearchUrl(c["case_number"]) })),
      { title: "datalex.am — search the party", url: datalexSearchUrl(), note: `type «${company["name"] || ""}» into the respondent field` },
      ...noticeLinks(notice),
    ],
  };
}

// ---------------------------------------------------------------- graph
/** Nodes by id and the edges between them; an edge is kept once and only between known nodes. */
export class Graph {
  nodes = new Map<string, Rec>();
  edges: Rec[] = [];
  private seen = new Set<string>();

  edge(src: string, dst: string, kind: string, rest: Rec = {}): void {
    const key = JSON.stringify([src, dst, kind, rest["label"] ?? null]);
    if (src === dst || this.seen.has(key) || !this.nodes.has(src) || !this.nodes.has(dst)) return;
    this.seen.add(key);
    if (Object.hasOwn(rest, "evidence")) rest["evidence"] = karg.publicUrl(rest["evidence"]);
    this.edges.push({ source: src, target: dst, kind, ...rest });
  }

  ofType(kind: string): Rec[] {
    return [...this.nodes.values()].filter((n) => n["type"] === kind);
  }
}

export function developerId(d: Rec): string {
  return `dev:${truthy(d["slug"]) ? d["slug"] : norm(d["group"])}`;
}

export interface Inputs {
  raw: Rec;
  aliases: Map<string, Set<string>>;
  fixes: Rec;
  dropped: Set<string>;
  notices: Rec;
  register: Rec;
}

/** The crawl, refreshed from the dataset, plus the hand fixes, the register and the bulletin. */
export function loadInputs(): Inputs {
  const raw = readOrdered(paths.raw);
  // Grades, court counts, verification links and cases come from the dataset, not from the crawl,
  // so refresh them here — a rebuild after /nb-reputation then shows the current record.
  const fresh = new Map(developers().map((d) => [d["group"] as string, d]));
  for (const d of raw["developers"] as Rec[]) {
    const f = fresh.get(d["group"]);
    if (!f) continue;
    for (const key of ["cases", "verify_links", "grade", "score", "role", "court", "projects", "project_ids"]) if (truthy(f[key])) d[key] = f[key];
  }
  const manual: Rec = existsSync(paths.manual) ? JSON.parse(readFileSync(paths.manual, "utf8")) : {};
  // every name a company was searched under, so a court record filed under the brand name still matches
  const aliases = new Map<string, Set<string>>();
  for (const d of raw["developers"] as Rec[]) {
    for (const r of d["resolved"] as Rec[]) {
      if (!truthy(r["tax_id"])) continue;
      const names = aliases.get(r["tax_id"]) ?? new Set<string>();
      aliases.set(r["tax_id"], names);
      for (const n of [r["name_hy"], r["matched_name"]]) if (truthy(n)) names.add(n);
    }
  }
  return {
    raw, aliases,
    fixes: orEmpty(manual["companies"]), dropped: new Set(orList(manual["drop_companies"])),
    // collected by scraper/azdarar.ts and scraper/eregister.ts
    notices: existsSync(paths.notices) ? JSON.parse(readFileSync(paths.notices, "utf8")) : {},
    register: existsSync(paths.register) ? JSON.parse(readFileSync(paths.register, "utf8")) : {},
  };
}

/** Developer nodes; returns the developers each registry company belongs to. */
export function addDevelopers(g: Graph, inp: Inputs): Map<string, Set<string>> {
  const devOfCompany = new Map<string, Set<string>>();
  for (const d of inp.raw["developers"] as Rec[]) {
    const did = developerId(d);
    g.nodes.set(did, { id: did, type: "developer", label: d["group"], projects: d["projects"],
      grade: d["grade"] ?? null, score: d["score"] ?? null, role: d["role"] ?? null,
      slug: d["slug"] ?? null, project_ids: orList(d["project_ids"]),
      lawsuits: orEmpty(d["court"])["respondent_by_individuals"] ?? null,
      cases: orList(d["cases"]),
      sources: [{ title: "Projects on the map", url: `index.html#dev=${quote(d["group"])}`, kind: "map" }, ...orList(d["verify_links"])] });
    for (const r of d["resolved"] as Rec[]) {
      const tax = r["tax_id"];
      if (truthy(tax) && !inp.dropped.has(tax) && (inp.raw["companies"] as Map<string, Rec>).has(tax)) {
        if (!devOfCompany.has(tax)) devOfCompany.set(tax, new Set());
        devOfCompany.get(tax)!.add(did);
      }
    }
  }
  return devOfCompany;
}

const REGISTRY_FIELDS = new Set(["name", "address", "director", "nace", "form"]);

/** Company nodes as the register shows them today, and the developer → company edges. */
export function addCompanies(g: Graph, inp: Inputs, devOfCompany: Map<string, Set<string>>): void {
  const { raw, register, notices, fixes } = inp;
  const rawDevs = raw["developers"] as Rec[];
  for (const [tax, c0] of raw["companies"] as Map<string, Rec>) {
    if (inp.dropped.has(tax)) continue;
    // only registry fields may be overridden by hand; "status" in a fix means the bankruptcy status,
    // not the register's, and must not overwrite it
    const fix = Object.fromEntries(Object.entries(orEmpty(lookup(fixes, tax))).filter(([k]) => REGISTRY_FIELDS.has(k)));
    // the register is today's record; the mirror's copy is older, and a hand fix still wins over both
    const current = Object.fromEntries(Object.entries(registerFields(lookup(register, tax))).filter(([, v]) => truthy(v)));
    // renamed only when neither name contains the other: the register quotes just the name, the
    // mirror sometimes kept the legal form with it («X» ԲԱՐԵԳՈՐԾԱԿԱՆ ՀԻՄՆԱԴՐԱՄ is still X)
    const newName = norm(current["name"]);
    const oldName = norm(c0["name"]);
    const former = newName && oldName && !oldName.includes(newName) && !newName.includes(oldName) ? c0["name"] : null;
    const names = new Set([...(inp.aliases.get(tax) ?? [])]);
    if (former) names.add(former);
    const c: Rec = { ...c0, ...current, ...fix, aliases: sorted(names) };
    const cid = `co:${tax}`;
    const bank = bankruptcyStatus(c, orList((raw["bankruptcy"] as Map<string, Rec[]>).get(tax)), fixes, lookup(notices, tax));
    g.nodes.set(cid, {
      id: cid, type: "company", label: truthy(c["name"]) ? c["name"] : tax, tax_id: tax,
      status: c["status"] ?? null, form: c["form"] ?? null, registered: c["registered"] ?? null,
      address: c["address"] ?? null, nace: c["nace"] ?? null, director: c["director"] ?? null,
      court_cases: c["court_cases"] ?? null, bankruptcy: bank, partial: truthy(c["partial"]) ? true : null,
      former_name: former, developers: sorted(devOfCompany.get(tax) ?? []),
      sources: companySources(tax, lookup(register, tax), lookup(notices, tax)),
    });
  }
  for (const [tax, devs] of devOfCompany) {
    for (const did of sorted(devs)) { // a set iterates in a different order every run
      let e: Rec = {};
      outer: for (const d of rawDevs) {
        for (const r of d["resolved"] as Rec[]) {
          if (r["tax_id"] === tax && developerId(d) === did) {
            e = r;
            break outer;
          }
        }
      }
      g.edge(did, `co:${tax}`, "entity", {
        label: e["match"] === "tax_id" ? "legal entity" : "legal entity (matched by name)",
        evidence: e["evidence_url"] ?? null, match: e["match"] ?? null, matched_name: e["matched_name"] ?? null,
      });
    }
  }
}

/**
 * The mirror's person records say who is one person across companies (its keys tell namesakes
 * apart); the register's owner declarations say whether each of them owns the company. An owner a
 * declaration names gets it as evidence, current or former; one the declarations never name is
 * left out. Returns the declared names each company's mirror owners account for, and how many
 * mirror links no declaration confirmed.
 */
export function addMirrorOwners(g: Graph, people: Map<string, Rec>, histories: Map<string, ReturnType<typeof ownerHistory>>): [Map<string, string[]>, number] {
  const claimed = new Map<string, string[]>();
  let dropped = 0;
  for (const [key, p] of people) {
    if (!isPerson(p["name"])) continue;
    const pid = `pe:${key}`;
    g.nodes.set(pid, { id: pid, type: "person", label: displayName(p["name"]) });
    for (const c of p["companies"] as Rec[]) {
      if (!g.nodes.has(`co:${c["tax_id"]}`)) continue;
      const history = histories.get(c["tax_id"]) ?? [];
      const owner = findOwner(g.nodes.get(pid)!["label"], history);
      if (history.length && !owner) {
        dropped++;
        continue;
      }
      if (owner) {
        if (!claimed.has(c["tax_id"])) claimed.set(c["tax_id"], []);
        claimed.get(c["tax_id"])!.push(owner.name);
      }
      g.edge(pid, `co:${c["tax_id"]}`, "founder", ownership(owner, c["share"] ?? null));
    }
  }
  return [claimed, dropped];
}

/** Directors named on a company card, and companies registered at the same legal address. */
export function addDirectorsAndAddresses(g: Graph): void {
  const byPersonName = new Map(g.ofType("person").map((n) => [norm(n["label"]), n["id"] as string]));
  for (const n of g.ofType("company")) {
    const pid = byPersonName.get(norm(pyStrip((n["director"] || "").split(",")[0]!)));
    if (truthy(n["director"]) && pid) g.edge(pid, n["id"], "director", { label: "director" });
  }
  const byAddress = new Map<string, string[]>();
  for (const n of g.ofType("company")) {
    if (truthy(n["address"]) && !NOISE_ADDRESS.test(n["address"])) {
      const key = normAddress(n["address"]);
      if (!byAddress.has(key)) byAddress.set(key, []);
      byAddress.get(key)!.push(n["id"]);
    }
  }
  for (const [addr, ids] of byAddress) {
    if (ids.length > 1 && ids.length <= 8) { // a shared office block is a hint; a mass-registration address is noise
      ids.forEach((a, i) => {
        for (const b of ids.slice(i + 1)) g.edge(a, b, "address", { label: "same legal address", detail: addr });
      });
    }
  }
}

/**
 * Keep only what connects something, then number the clusters; returns developers per cluster.
 *
 * Clusters come from the registry facts alone — the family layer is added afterwards and never
 * merges two clusters — so the page can show only clusters that link two developers.
 */
export function pruneAndCluster(g: Graph): Map<string, number> {
  const degree = new Map<string, number>();
  for (const e of g.edges) for (const x of [e["source"], e["target"]]) degree.set(x, (degree.get(x) ?? 0) + 1);
  for (const [nid, n] of [...g.nodes]) if (n["type"] !== "developer" && !degree.get(nid)) g.nodes.delete(nid);
  g.edges = g.edges.filter((e) => g.nodes.has(e["source"]) && g.nodes.has(e["target"]));
  const parent = new Map([...g.nodes.keys()].map((nid) => [nid, nid]));
  const find = (x: string): string => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x)!;
    }
    return x;
  };
  for (const e of g.edges) {
    const a = find(e["source"]);
    const b = find(e["target"]);
    if (a !== b) parent.set(a, b);
  }
  const compOf = new Map([...g.nodes.keys()].map((nid) => [nid, find(nid)]));
  const compDevs = new Map<string, number>();
  for (const [nid, n] of g.nodes) if (n["type"] === "developer") compDevs.set(compOf.get(nid)!, (compDevs.get(compOf.get(nid)!) ?? 0) + 1);
  const compId = new Map(sorted(new Set(compOf.values())).map((c, i) => [c, i]));
  for (const [nid, n] of g.nodes) {
    n["component"] = compId.get(compOf.get(nid)!);
    n["component_developers"] = compDevs.get(compOf.get(nid)!) ?? 0;
  }
  return compDevs;
}

/**
 * Owners the declarations name but the mirror never knew. Matched by name only inside the company's
 * own cluster: there a name collapses one person listed on two of the cluster's companies (or already
 * known to the mirror), and it can never tie two clusters — two developers — together.
 */
export function addDeclaredOwners(g: Graph, histories: Map<string, ReturnType<typeof ownerHistory>>, claimed: Map<string, string[]>): void {
  const inCluster = new Map<string, string>();
  const clusterKey = (component: number, key: string) => JSON.stringify([component, key]);
  for (const n of g.ofType("person")) {
    const k = clusterKey(n["component"], personKey(n["label"]));
    if (!inCluster.has(k)) inCluster.set(k, n["id"]);
  }
  for (const [tax, history] of histories) {
    const cid = `co:${tax}`;
    const company = g.nodes.get(cid);
    if (!company) continue;
    for (const owner of history) {
      if ((claimed.get(tax) ?? []).some((known) => samePerson(owner.name, known))) continue;
      const key = clusterKey(company["component"], personKey(owner.name));
      let pid = inCluster.get(key);
      if (!pid) {
        pid = `pe:${tax}:${norm(owner.name).replaceAll(" ", "_")}`;
        inCluster.set(key, pid);
        g.nodes.set(pid, { id: pid, type: "person", label: displayName(owner.name),
          component: company["component"], component_developers: company["component_developers"] });
      }
      g.edge(pid, cid, "founder", ownership(owner as unknown as Rec));
    }
  }
}

/** Each person's company count and the declarations that name them. */
export function summarisePeople(g: Graph): void {
  const held = new Map<string, Rec[]>();
  for (const e of g.edges) {
    if (e["kind"] !== "founder") continue;
    if (!held.has(e["source"])) held.set(e["source"], []);
    held.get(e["source"])!.push(e);
  }
  for (const n of g.ofType("person")) {
    const mine = held.get(n["id"]) ?? [];
    n["companies"] = mine.length;
    n["sources"] = mine.filter((e) => truthy(e["evidence"])).map((e) => (
      { title: `Owner declaration — ${g.nodes.get(e["target"])!["label"]}`, url: e["evidence"], note: e["declared"] ?? null, kind: "declaration",
        of: g.nodes.get(e["target"])!["label"] })).slice(0, 6);
  }
}

/**
 * People who may be one person, or one family. No Armenian public register records kinship, so
 * nothing here is asserted as fact: a confirmed tie comes from family_ties.json with the document that
 * confirms it, and a shared surname inside one cluster is published as a lead to check.
 */
export function addFamilyLayer(g: Graph): void {
  const ties: Rec[] = orList(existsSync(paths.family) ? JSON.parse(readFileSync(paths.family, "utf8"))["ties"] : []).filter(
    (t) => truthy(t["a"]) && truthy(t["b"]) && !truthy(t["_example"]));
  const byKey = new Map<string, string>();
  for (const n of g.ofType("person")) {
    byKey.set(n["id"], n["id"]);
    byKey.set(n["id"].slice(n["id"].indexOf(":") + 1), n["id"]);
    if (!byKey.has(norm(n["label"]))) byKey.set(norm(n["label"]), n["id"]);
  }
  for (const t of ties) {
    const a = byKey.get(t["a"]) || byKey.get(norm(t["a"]));
    const b = byKey.get(t["b"]) || byKey.get(norm(t["b"]));
    if (a && b) g.edge(a, b, "family", { label: truthy(t["relation"]) ? t["relation"] : "family tie", evidence: t["source_url"] ?? null, detail: t["note"] ?? null });
  }
  const byCluster = new Map<number, Rec[]>();
  for (const n of g.ofType("person")) {
    if (!byCluster.has(n["component"])) byCluster.set(n["component"], []);
    byCluster.get(n["component"])!.push(n);
  }
  for (const group of byCluster.values()) {
    group.forEach((a, i) => {
      for (const b of group.slice(i + 1)) {
        if (personKey(a["label"]) === personKey(b["label"])) {
          g.edge(a["id"], b["id"], "same_person", { label: "same name — probably one person, two owner records" });
        } else if (surname(a["label"]) && translateSpelling(surname(a["label"])) === translateSpelling(surname(b["label"]))) {
          g.edge(a["id"], b["id"], "family_lead", { label: "same surname in one cluster — possible relative, unverified" });
        }
      }
    });
  }
}

export function buildMeta(g: Graph, inp: Inputs, compDevs: Map<string, number>, ownersDropped: number): Rec {
  const edges = g.edges;
  const count = (kind: string, test: (e: Rec) => boolean = () => true) => edges.filter((e) => e["kind"] === kind && test(e)).length;
  const flagged = g.ofType("company").filter((n) => truthy(n["bankruptcy"]));
  const register = Object.values(inp.register) as Rec[];
  const bankruptcies: Record<string, number> = {};
  for (const n of flagged) bankruptcies[n["bankruptcy"]["status"]] = (bankruptcies[n["bankruptcy"]["status"]] ?? 0) + 1;
  let registerDate: string | null = null;
  for (const r of register) {
    const checked: string = truthy(r["checked"]) ? r["checked"] : "";
    if (registerDate === null || pyCompare(checked, registerDate) > 0) registerDate = checked;
  }
  return {
    generated: today(),
    crawled: inp.raw["generated"] ?? null,
    developers: g.ofType("developer").length,
    companies: g.ofType("company").length,
    people: g.ofType("person").length,
    edges: edges.length,
    matched_by_tax_id: count("entity", (e) => e["match"] === "tax_id"),
    matched_by_name: count("entity", (e) => e["match"] === "name"),
    unresolved_entities: (inp.raw["developers"] as Rec[]).reduce((n, d) => n + (d["resolved"] as Rec[]).filter((r) => !truthy(r["tax_id"])).length, 0),
    linked_clusters: [...compDevs.values()].filter((n) => n > 1).length,
    family_ties: count("family"),
    family_leads: count("family_lead") + count("same_person"),
    bankruptcies,
    confirmed_bankruptcies: flagged.filter((n) => truthy(n["bankruptcy"]["confirmed_by"])).length,
    azdarar_checked: Object.keys(inp.notices).length,
    register_checked: register.filter((r) => !Object.hasOwn(r, "error")).length,
    register_date: registerDate,
    owners_confirmed: count("founder", (e) => truthy(e["current"])),
    owners_former: count("founder", (e) => e["current"] === false),
    owners_unconfirmed: count("founder", (e) => truthy(e["unconfirmed"])),
    owners_dropped: ownersDropped,
    sources: [
      { title: "e-register.moj.am — state register of legal entities", url: "https://e-register.moj.am/hy/search/companies" },
      { title: "e-register.moj.am — company search by tax id", url: "https://e-register.moj.am/hy/search/companies" },
      { title: "datalex.am — judicial information system", url: datalexSearchUrl() },
      { title: "azdarar.am — official bulletin (bankruptcy notices)", url: "https://www.azdarar.am/" },
    ],
  };
}

/** Assemble web/data/connections.json from the crawl, the register and the bulletin. */
export function build(): Rec {
  const inp = loadInputs();
  const g = new Graph();
  const devOfCompany = addDevelopers(g, inp);
  addCompanies(g, inp, devOfCompany);
  const histories = new Map([...(inp.raw["companies"] as Map<string, Rec>).keys()].map((tax) => [tax, ownerHistory(lookup(inp.register, tax))]));
  const [claimed, ownersDropped] = addMirrorOwners(g, inp.raw["people"], histories);
  addDirectorsAndAddresses(g);
  const compDevs = pruneAndCluster(g);
  addDeclaredOwners(g, histories, claimed);
  summarisePeople(g);
  addFamilyLayer(g);
  const meta = buildMeta(g, inp, compDevs, ownersDropped);
  const graph = linkFixes.apply({ meta, nodes: [...g.nodes.values()], edges: g.edges });
  writeText(paths.out, pyDumps(graph, { ensureAscii: false }));
  out(pyDumps(meta, { ensureAscii: false, indent: 1 }));
  return meta;
}

export function status(): void {
  if (!existsSync(paths.raw)) {
    out("no crawl yet — run: node scraper/connections.ts crawl");
    return;
  }
  const raw = readOrdered(paths.raw);
  const resolved: Rec[] = (raw["developers"] as Rec[]).flatMap((d) => d["resolved"]);
  const matches: Record<string, number> = {};
  for (const r of resolved) {
    const k = truthy(r["match"]) ? r["match"] : "unresolved";
    matches[k] = (matches[k] ?? 0) + 1;
  }
  console.log(pyDumps({
    crawled: raw["generated"],
    developers: raw["developers"].length,
    entities: resolved.length,
    resolved: matches,
    companies: raw["companies"].size,
    people: raw["people"].size,
    companies_with_bankruptcy_cases: raw["bankruptcy"].size,
  }, { ensureAscii: false, indent: 1 }));
}

/** Command line: `crawl`, `bankruptcy`, `build` or `status`; returns the exit code. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [cmd, ...rest] = argv;
  const usage = (msg: string) => {
    process.stderr.write(`usage: connections.ts {crawl,bankruptcy,build,status} ...\nconnections.ts: error: ${msg}\n`);
    return 2;
  };
  if (cmd === "crawl") {
    const { values } = parseArgs({ args: rest, options: { limit: { type: "string" }, workers: { type: "string", default: "4" },
      "skip-datalex": { type: "boolean", default: false }, deep: { type: "boolean", default: false } } });
    await crawl({ limit: values.limit ? Number(values.limit) : null, workers: Number(values.workers), skipDatalex: values["skip-datalex"]!, deep: values.deep! });
    build();
  } else if (cmd === "bankruptcy") {
    const { values } = parseArgs({ args: rest, options: { workers: { type: "string", default: "3" }, limit: { type: "string" } } });
    await bankruptcyPass(Number(values.workers), values.limit ? Number(values.limit) : null);
    build();
  } else if (cmd === "build") build();
  else if (cmd === "status") status();
  else return usage("the following arguments are required: cmd");
  return 0;
}

if (import.meta.main) process.exitCode = await main();
