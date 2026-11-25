/**
 * The official state register (e-register.moj.am): company cards and beneficial-owner declarations.
 *
 * karg.am, the mirror the connections crawl was built from, answers 403 to everyone since 2026-09-21.
 * The register itself publishes, per company, its current name, status, legal address and every
 * beneficial-owner declaration it filed; each declaration is a public page naming the owners and their
 * shares. Those pages are what makes an ownership link in the graph verifiable, so this module reads
 * them for every company in the graph and writes scraper/eregister.json.
 *
 * Usage:
 *     node scraper/eregister.ts crawl [--limit N] [--refresh]   # every tax ID in connections_raw.json
 *     node scraper/eregister.ts company 00144692                # one company, printed
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { request, writeText } from "./fetch.ts";
import { pyCompare, pyDumps, pyRound, today } from "./pycompat.ts";
import { PY_SPACE, htmlText as _text, truthy } from "./textutil.ts";

/** Loose JSON as the register pages are turned into. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

export const BASE = "https://e-register.moj.am";
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
export const HERE = dirname(fileURLToPath(import.meta.url));
export const CACHE_DIR = join(HERE, ".cache_eregister");
export const RAW = join(HERE, "connections_raw.json");
export const OUT = join(HERE, "eregister.json");
/** Locations that tests point elsewhere (module exports can't be reassigned). */
export const paths = { cacheDir: CACHE_DIR, raw: RAW, out: OUT };
/** Seconds between requests; `request` enforces fetch.ts's per-host interval, which is 1 s by default. */
export const MIN_INTERVAL = 1.0;
/** "nothing recorded about liquidation or termination" */
export const NO_LIQUIDATION = "տեղեկություններ գրառված չեն";

const USAGE = `crawl [--limit N] [--refresh]   every tax ID in connections_raw.json
company TAX_ID                 one company, printed`;

/**
 * Top-level entries of a JSON object in file order. `JSON.parse` lists integer-like keys ("12345678")
 * first, Python's `json.load` keeps the file's order; use this for dicts keyed by IDs whose order reaches
 * the output.
 */
export function loadOrdered(text: string): Map<string, unknown> {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const keys: string[] = [];
  let i = text.indexOf("{") + 1;
  for (;;) {
    while (i < text.length && /[\s,]/.test(text[i]!)) i++;
    if (text[i] !== '"') break;
    let j = i + 1;
    while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    keys.push(JSON.parse(text.slice(i, j + 1)) as string);
    i = j + 1;
    while (/\s/.test(text[i]!)) i++;
    i++;
    let depth = 0;
    for (; i < text.length; i++) {
      const c = text[i]!;
      if (c === '"') {
        i++;
        while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      } else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") {
        if (depth === 0) break;
        depth--;
      } else if (c === "," && depth === 0) break;
    }
  }
  return new Map([...new Set(keys)].map((k) => [k, parsed[k]]));
}

/** Rewrite `\s`/`\S` to Python's whitespace set (differs from JS at U+FEFF, U+001C-U+001F, U+0085). */
export function pyre(re: RegExp): RegExp {
  const src = re.source;
  let out = "";
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\") {
      const n = src[++i]!;
      out += n === "s" ? (inClass ? PY_SPACE : `[${PY_SPACE}]`) : n === "S" ? `[^${PY_SPACE}]` : c + n;
    } else {
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      out += c;
    }
  }
  return new RegExp(out, re.flags);
}
export function searchUrl(taxId: string): string {
  return `${BASE}/hy/search/companies?query=${taxId}`;
}

/** Path of the cached page for a register path. */
export function _cacheFile(path: string): string {
  const slug = path.replace(/^\/+|\/+$/g, "").replace(/[^\p{L}\p{N}_.-]+/gu, "_");
  return join(paths.cacheDir, [...slug].slice(0, 180).join("") + ".html");
}

/** Fetch a register page (cached on disk, one request a second); "" when it cannot be read. */
export async function _get(path: string, refresh = false): Promise<string> {
  mkdirSync(paths.cacheDir, { recursive: true });
  const cf = _cacheFile(path);
  if (existsSync(cf) && !refresh) return readFileSync(cf, "utf8");
  try {
    const page = await request(BASE + path, { headers: { "User-Agent": UA, "Accept-Language": "hy,en;q=0.8" }, timeout: 40 });
    writeText(cf, page);
    return page;
  } catch {
    return "";
  }
}

/** Text of the `<dd>` following the `<dt>` with this label, or null. */
export function _detail(page: string, label: string): string | null {
  const m = pyre(new RegExp(`<dt>\\s*${label.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s*</dt>\\s*<dd>(.*?)</dd>`, "su")).exec(page);
  return m ? _text(m[1]) : null;
}

/** The register's own id for a tax ID: {"company_id", "name"} or {"error"} (none / several hits). */
export async function findCompany(taxId: string, refresh = false): Promise<Rec> {
  const page = await _get(searchUrl(taxId).slice(BASE.length), refresh);
  const hits = [...page.matchAll(pyre(/<a href="\/hy\/companies\/(\p{Nd}+)">\s*<h4>(.*?)<\/h4>/gsu))].map((m) => [m[1]!, m[2]!] as const);
  if (hits.length !== 1) {
    return { error: !hits.length ? "not found" : `${hits.length} companies match`, hits: hits.map((h) => h[0]).slice(0, 5) };
  }
  return { company_id: hits[0]![0], name: _text(hits[0]![1]) };
}

/** Name, status, registration, address and the list of owner declarations (newest first). */
export async function companyCard(companyId: string, refresh = false): Promise<Rec> {
  const page = await _get(`/hy/companies/${companyId}`, refresh);
  if (!page) return { error: "company page unreadable" };
  const title = pyre(/class="border company-title">\s*<h4>(.*?)<\/h4>/su).exec(page);
  const status = _detail(page, "Կարգավիճակ") || "";
  const decls = [...page.matchAll(pyre(/<a href="(\/hy\/companies\/\p{Nd}+\/declarations\/[0-9a-f-]{36})">\s*([\p{Nd}-]{10} [\p{Nd}:]{5})\s*<\/a>/gu))].map((m) => [m[1]!, m[2]!] as const);
  return {
    company_id: companyId,
    url: `${BASE}/hy/companies/${companyId}`,
    name: title ? _text(title[1]) : null,
    tax_id: _detail(page, "ՀՎՀՀ"),
    active: status.includes(NO_LIQUIDATION),
    status_text: status,
    registered: _detail(page, "Գրանցման ամսաթիվ"),
    address: _detail(page, "Գտնվելու վայր"),
    declarations: [...decls].sort((a, b) => pyCompare(b[1], a[1])).map(([u, d]) => ({ url: BASE + u, filed: d })),
  };
}

/** The key/value rows of a declaration fragment, in page order. */
export function _rows(fragment: string): [string, string][] {
  return [...fragment.matchAll(pyre(/class="decl-row-key decl-row">(.*?)<\/div>\s*<div class="decl-row-val decl-row">(.*?)<\/div>/gsu))].map((m) => [_text(m[1]), _text(m[2])]);
}

/** One beneficial-owner declaration: confirmation date, company name and the owners it names. */
export async function declaration(url: string, refresh = false): Promise<Rec> {
  const page = await _get(url.startsWith(BASE) ? url.slice(BASE.length) : url, refresh);
  if (!page) return { url, error: "declaration unreadable" };
  const approved = pyre(/class="pdf-approved">\s*[^<\p{Nd}]*([\p{Nd}/]{10})/u).exec(page);
  const sections = page.split('class="decl-section-name">');
  const owners: Rec[] = [];
  let name: string | null | undefined = null;
  for (const sec of sections.slice(1)) {
    const heading = _text(sec.split("</div>")[0]);
    if (heading === "Կազմակերպություն") {
      name = new Map(_rows(sec)).get("Անվանում");
    } else if (heading === "Իրական շահառուներ") {
      let person: Rec = {};
      for (const [key, val] of _rows(sec)) {
        if (key === "Անուն") {
          if (truthy(person)) owners.push(person);
          person = { first: val };
        } else if (key === "Ազգանուն") person["last"] = val;
        else if (key === "Քաղաքացիություն") person["citizenship"] = val;
        else if (key.startsWith("Իրական շահառու դառնալու")) person["since"] = val;
        else if (key.startsWith("Մասնակցության չափ")) {
          const share = /[\p{Nd}.]+/u.exec(val);
          person["share"] = share ? pyRound(floatOf(share[0]), 2) : null;
        }
      }
      if (truthy(person)) owners.push(person);
    }
  }
  return { url, approved: approved ? approved[1] : null, name: name ?? null, owners };
}

/** `float(text)` for a run of digits and dots; throws like Python's ValueError. */
function floatOf(text: string): number {
  if (!/^(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/.test(text)) throw new Error(`ValueError: could not convert string to float: '${text}'`);
  return Number(text);
}

/**
 * Everything the register publishes for one tax ID, with the owners named in every declaration.
 *
 * Older declarations are what show a former owner: someone the latest one no longer names. A
 * declaration is a filed document at its own address and never changes, so a refresh re-reads the
 * company card (which lists any new declaration) but takes known declarations from the cache.
 */
export async function company(taxId: string, refresh = false, companyId?: string | null): Promise<Rec> {
  const base = { tax_id: taxId, search_url: searchUrl(taxId) };
  if (!companyId) {
    const found = await findCompany(taxId, refresh);
    if ("error" in found) return { ...base, ...found };
    companyId = found["company_id"] as string;
  }
  const card = await companyCard(companyId, refresh);
  for (const d of truthy(card["declarations"]) ? (card["declarations"] as Rec[]) : []) {
    const { url: _url, ...rest } = await declaration(d["url"]);
    Object.assign(d, rest);
  }
  return { ...base, ...card, checked: today() };
}

/** Atomically write the output JSON (keys in the given order, no trailing newline). */
export function save(out: Map<string, Rec>): void {
  writeText(paths.out, pyDumps(out, { ensureAscii: false, indent: 1 }));
}

/** Read every tax ID of connections_raw.json (or the first `limit`) that is not in eregister.json yet. */
export async function crawl(limit?: number | null, refresh = false): Promise<Map<string, Rec>> {
  const raw = JSON.parse(readFileSync(paths.raw, "utf8")) as { companies: Record<string, unknown> };
  const all = Object.keys(raw.companies).sort(pyCompare);
  const taxes = limit == null ? all : all.slice(0, limit);
  const out = new Map(existsSync(paths.out) ? ([...loadOrdered(readFileSync(paths.out, "utf8"))] as [string, Rec][]) : []);
  let i = 0;
  for (const tax of taxes) {
    i++;
    if (out.has(tax) && !refresh) continue;
    // the tax ID → register id mapping does not change, so a refresh goes straight to the card
    out.set(tax, await company(tax, refresh, (out.get(tax) || {})["company_id"]));
    if (i % 25 === 0) {
      console.log(`  ${i}/${taxes.length}`);
      save(out);
    }
  }
  save(out);
  const found = [...out.values()].filter((c) => !("error" in c));
  const name = paths.out.split("/").pop();
  console.log(`${name}: ${out.size} tax IDs, ${found.length} found, ${found.filter((c) => truthy(c["declarations"])).length} with owner declarations`);
  return out;
}

/** Command line: `crawl [--limit N] [--refresh]` or `company TAX_ID`; returns the exit code. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const fail = (msg: string) => {
    process.stderr.write(`usage: eregister.ts [-h] {crawl,company} ...\neregister.ts: error: ${msg}\n`);
    return 2;
  };
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help") {
    console.log(`usage: eregister.ts [-h] {crawl,company} ...\n\n${USAGE}`);
    return 0;
  }
  if (cmd === "crawl") {
    let limit: number | undefined;
    let refresh = false;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      if (a === "--refresh") refresh = true;
      else if (a === "--limit" || a.startsWith("--limit=")) {
        const v = a === "--limit" ? rest[++i] : a.slice("--limit=".length);
        if (v === undefined || !/^\s*[+-]?[0-9]+\s*$/.test(v)) return fail(`argument --limit: invalid int value: ${v === undefined ? "" : `'${v}'`}`);
        limit = Number(v);
      } else return fail(`unrecognized arguments: ${a}`);
    }
    await crawl(limit, refresh);
    return 0;
  }
  if (cmd === "company") {
    if (rest.length !== 1) return fail(rest.length ? `unrecognized arguments: ${rest.slice(1).join(" ")}` : "the following arguments are required: tax_id");
    console.log(pyDumps(await company(rest[0]!), { ensureAscii: false, indent: 1 }));
    return 0;
  }
  return fail(cmd === undefined ? "the following arguments are required: cmd" : `argument cmd: invalid choice: '${cmd}' (choose from 'crawl', 'company')`);
}

if (import.meta.main) process.exitCode = await main();
