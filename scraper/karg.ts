/**
 * Company registry lookup on karg.am, the public mirror of e-register.moj.am (state register)
 * and of its beneficial-owner register (BOR).
 *
 * What it gives per company: status (active/inactive), legal form, registration date, legal address,
 * NACE activity, director, founders with their shares, and the pages of those founders, which list
 * every other company the same person holds. Those shared people are what the connections graph is
 * built from.
 *
 * Usage:
 *     import { search, company, founder } from "./karg.ts";
 *     const hits = await search("Կապիտալ Բիլդ");   // [{tax_id, name, status, address, nace, url}, …]
 *     const c = await company("00144692");          // card: director, founders, address, status, …
 *     const p = await founder(c.founders[0].key);   // that person's other companies
 *
 * CLI:
 *     node karg.ts search "Կապիտալ Բիլդ"
 *     node karg.ts company 00144692
 *     node karg.ts founder c8960556deb4
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { INTERVALS, request } from "./fetch.ts";
import { pyDumps, pyRound, quote } from "./pycompat.ts";
import { PY_SPACE, htmlText, isoDay, pyStrip, truthy } from "./textutil.ts";

export const BASE = "https://karg.am";
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
export const CACHE_DIR = join(dirname(fileURLToPath(import.meta.url)), ".cache_karg");
/** Where fetched pages are cached; tests point this at a temporary directory (module exports can't be stubbed). */
export const paths = { cacheDir: CACHE_DIR };
/** polite delay between requests, shared by all concurrent callers (seconds) */
export const MIN_INTERVAL = 0.4;
export const SOURCE_NOTE = "karg.am (mirror of e-register.moj.am / BOR)";
export const ROLES: Record<string, string> = { "Հիմնադիր": "founder", "Ղեկավար": "director", "Տնօրեն": "director", "Գլխավոր տնօրեն": "director" };

// The shared pause is enforced below; fetch.ts must not add its own on top.
INTERVALS["karg.am"] = 0;

const roleOf = (label: string | null | undefined): string | null => (label && Object.hasOwn(ROLES, label) ? ROLES[label]! : null);
const S = PY_SPACE;

let gate: Promise<unknown> = Promise.resolve();
let lastCall = 0;

/** Wait until MIN_INTERVAL has passed since the previous request of any caller. */
function throttle(): Promise<void> {
  const turn = gate.then(async () => {
    const wait = MIN_INTERVAL - (performance.now() / 1000 - lastCall);
    if (wait > 0) await sleep(wait * 1000);
    lastCall = performance.now() / 1000;
  });
  gate = turn.catch(() => undefined);
  return turn;
}

// ---------------------------------------------------------------- fetching
export function companyUrl(taxId: string): string {
  return `${BASE}/company/${taxId}?lang=hy`;
}

const KARG_COMPANY = /karg\.am\/company\/([0-9]+)/;

/**
 * A link a reader can actually open.
 *
 * karg.am started answering 403 to every request (browsers included) on 2026-09-21, so a company
 * page is swapped for the same company in the state register, and anything else is dropped.
 */
export function publicUrl(url: string | null | undefined): string | null | undefined {
  if (!url || !url.includes("karg.am")) return url;
  const m = KARG_COMPANY.exec(url);
  return m ? `https://e-register.moj.am/hy/search/companies?query=${m[1]}` : null;
}

export function founderUrl(key: string): string {
  return `${BASE}/founder/${key}?lang=hy`;
}

export function searchUrl(query: string): string {
  return `${BASE}/search?q=${quote(query)}`;
}

/** GET `url` as text, with an on-disk cache and a polite shared delay. "" when the request fails. */
async function fetchPage(url: string): Promise<string> {
  mkdirSync(paths.cacheDir, { recursive: true });
  const name = Array.from(url.split("://").at(-1)!.replace(/[^\p{L}\p{N}_.-]+/gu, "_")).slice(0, 150).join("");
  const cf = join(paths.cacheDir, `${name}.html`);
  if (existsSync(cf)) return readFileSync(cf, "utf8");
  await throttle();
  try {
    const body = await request(url, { timeout: 60, headers: { "User-Agent": UA, "Accept-Language": "hy,en;q=0.8" } });
    writeFileSync(cf, body, "utf8");
    return body;
  } catch (e) {
    console.error(`karg: ${url}: ${(e as Error).message}`);
    return "";
  }
}

// ---------------------------------------------------------------- parsing
const _txt = htmlText;

/** Page heading without the trailing country/status badge. */
function h1(page: string): string | null {
  const m = /<h1[^>]*>(.*?)<\/h1>/s.exec(page);
  return m ? _txt(m[1]!.replace(/<span.*?<\/span>/gs, " ")) : null;
}

/** The <dl class="k-facts"> table as {label: value text}. */
function facts(page: string): Record<string, string> {
  const m = /<dl class="k-facts">(.*?)<\/dl>/s.exec(page);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const [, k, v] of m[1]!.matchAll(new RegExp(`<dt>(.*?)</dt>[${S}]*<dd[^>]*>(.*?)</dd>`, "gsu"))) out[_txt(k)] = _txt(v);
  return out;
}

/** Registry status normalised to "active" / "inactive" (Գործող / Չգործող). */
function status(value: string): string | null {
  if (!value) return null;
  if (value.includes("Չգործող") || value.includes("Ոչ գործող")) return "inactive";
  return value.includes("Գործող") ? "active" : null;
}

const date = isoDay;
const orElse = <T>(a: T | undefined, b: T | undefined): T | undefined => (truthy(a) ? a : b);

export interface SearchHit {
  tax_id: string;
  name: string;
  status: string | null;
  address: string | null;
  nace: string | null;
  url: string;
}

/** Company search by name. Returns [{tax_id, name, status, address, nace, url}, …]. */
export async function search(query: string, limit = 10): Promise<SearchHit[]> {
  const page = await fetchPage(searchUrl(query));
  const out: SearchHit[] = [];
  for (const [, taxId, body] of page.matchAll(/<a class="k-row" href="\/company\/([0-9]+)[^"]*">(.*?)<\/a>/gs)) {
    const name = body!.includes("<strong>") ? _txt(/<strong>(.*?)<\/strong>/s.exec(body!)![1]!) : "";
    const small = body!.includes("<small>") ? _txt(/<small>(.*?)<\/small>/s.exec(body!)![1]!) : "";
    const parts = small.split("·").map(pyStrip);
    out.push({
      tax_id: taxId!, name, status: status(small),
      address: parts.length > 2 ? parts[2]! : null, nace: parts.length > 3 ? parts[3]! : null,
      url: companyUrl(taxId!),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export interface Founder {
  key: string;
  name: string;
  share: number | null;
  url: string;
}

export interface Company {
  tax_id: string;
  name: string | null;
  status: string | null;
  status_text: string | null;
  form: string | null;
  registered: string | null;
  address: string | null;
  nace: string | null;
  director: string | null;
  founders: Founder[];
  taxes_amd: number | null;
  court_cases: number | null;
  link_hints: Record<string, number>;
  url: string;
  source: string;
}

/** One company card: registry facts, director and founders (with shares and founder page keys). */
export async function company(taxId: string): Promise<Company | null> {
  const page = await fetchPage(companyUrl(taxId));
  if (!page || !page.includes("k-facts")) return null;
  const f = facts(page);
  const name = h1(page);
  const founders: Founder[] = [];
  const fsec = /<!-- Founders -->(.*?)<\/section>/s.exec(page);
  if (fsec) {
    for (const [, card] of fsec[1]!.matchAll(new RegExp(`<div class="k-founder-card">(.*?)</div>[${S}]*</div>`, "gsu"))) {
      const link = /href="\/founder\/([0-9a-f]+)[^"]*"[^>]*>(.*?)<\/a>/s.exec(card!);
      const share = /k-fn-val">([0-9.]+)/.exec(card!);
      if (link) {
        founders.push({ key: link[1]!, name: _txt(link[2]!), share: share ? pyRound(Number(share[1]), 2) : null, url: founderUrl(link[1]!) });
      }
    }
  }
  const director = orElse(f["Տնօրեն"], f["Ղեկավար"]);
  const links = /<h2>Կապված Ընկերություններ<\/h2>(.*?)<\/section>/s.exec(page);
  const hints: Record<string, number> = {};
  if (links) {
    for (const [label, key] of [["Ընդհանուր հիմնադիր", "shared_founder"], ["Ընդհանուր հասցե", "shared_address"],
      ["Ընդհանուր կայք", "shared_website"], ["Ընդհանուր ղեկավար", "shared_director"]] as const) {
      const m = new RegExp(`${label}: ([0-9]+)`).exec(links[1]!);
      if (m) hints[key] = Number(m[1]);
    }
  }
  const cases = new RegExp(`Դատական գործեր</div>[${S}]*<div class="k-court-value">([0-9]+)`, "u").exec(page);
  return {
    tax_id: taxId, name, status: status(f["Կարգավիճակ"] ?? ""),
    status_text: f["Կարգավիճակ"] ?? null, form: f["Կազմակերպաիրավական ձև"] ?? null,
    registered: date(f["Գրանցման ամսաթիվ"] ?? ""), address: f["Իրավաբանական հասցե"] ?? null,
    nace: f["NACE ծածկագիր"] ?? null, director: director ?? null, founders,
    taxes_amd: Number((f["Վճարված հարկեր"] ?? "").replace(/[^0-9]/g, "") || 0) || null,
    court_cases: cases ? Number(cases[1]) : null,
    link_hints: hints, url: companyUrl(taxId), source: SOURCE_NOTE,
  };
}

export interface FounderCompany {
  tax_id: string;
  name: string;
  status: string | null;
  role: string | null;
  share: number | null;
  address: string | null;
  registered: string | null;
  url: string;
}

export interface FounderPage {
  key: string;
  name: string | null;
  companies: FounderCompany[];
  related_people: { key: string; name: string; role: string | null; url: string }[];
  url: string;
  source: string;
}

/** One person's page: every company they founded or run, plus the people they share companies with. */
export async function founder(key: string): Promise<FounderPage | null> {
  const page = await fetchPage(founderUrl(key));
  if (!page || !page.includes("/company/")) return null;
  const name = h1(page);
  const companies: FounderCompany[] = [];
  for (const [, taxId, body] of page.matchAll(/href="\/company\/([0-9]+)[^"]*"[^>]*>(.*?)<\/a>/gs)) {
    const smalls = [...body!.matchAll(/<small[^>]*>(.*?)<\/small>/gs)].map((m) => m[1]!);
    const cname = body!.includes("<strong>") ? _txt(/<strong>(.*?)<\/strong>/s.exec(body!)![1]!) : _txt(body!);
    const role = new RegExp(`(Հիմնադիր|Ղեկավար|Տնօրեն)(?:[${S}]*\\(([0-9.]+)%\\))?`, "u").exec(_txt(body!));
    const address = smalls.length > 1 ? pyStrip(_txt(smalls[1]!).split("·")[0]!) : null;
    if (!cname) continue;
    companies.push({
      tax_id: taxId!, name: cname, status: status(smalls.length ? _txt(smalls[0]!) : ""),
      role: role ? roleOf(role[1]) : null,
      share: role && role[2] ? pyRound(Number(role[2]), 2) : null,
      address: address || null, registered: smalls.length > 1 ? date(_txt(smalls[1]!)) : null,
      url: companyUrl(taxId!),
    });
  }
  const people: FounderPage["related_people"] = [];
  const rel = /Կապակցված անձինք(.*?)(?:<\/section>|<footer)/s.exec(page);
  if (rel) {
    for (const [, pkey, body] of rel[1]!.matchAll(/href="\/founder\/([0-9a-f]+)[^"]*"[^>]*>(.*?)<\/a>/gs)) {
      const pname = /<strong>(.*?)<\/strong>/s.exec(body!);
      const role = body!.includes("<small>") ? _txt(/<small>(.*?)<\/small>/s.exec(body!)![1]!) : null;
      people.push({ key: pkey!, name: pname ? _txt(pname[1]!) : _txt(body!), role: roleOf(role), url: founderUrl(pkey!) });
    }
  }
  return { key, name, companies, related_people: people, url: founderUrl(key), source: SOURCE_NOTE };
}

async function main(args: string[]): Promise<number> {
  const [cmd = "--help", ...rest] = args;
  const dump = (v: unknown) => console.log(pyDumps(v, { ensureAscii: false, indent: 1 }));
  if (cmd === "search" && rest.length) dump(await search(rest.join(" ")));
  else if (cmd === "company" && rest.length) dump(await company(rest[0]!));
  else if (cmd === "founder" && rest.length) dump(await founder(rest[0]!));
  else {
    console.log("usage: node karg.ts search <query> | company <tax id> | founder <key>");
    return 1;
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
