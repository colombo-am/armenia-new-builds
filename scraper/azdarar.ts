/**
 * Official bulletin lookup on azdarar.am — the notices that make a bankruptcy official.
 *
 * azdarar.am serves the Republic of Armenia's public notices, including "«X» ՍՊԸ-ն սնանկ ճանաչելու և
 * սնանկության գործով կառավարիչ նշանակելու մասին". It refuses connections from outside Armenia, so this
 * module is meant to be run **from an Armenian network** (or any host that can reach the site); the rest
 * of the pipeline treats its output as an optional, hand-collected evidence file.
 *
 * Usage (on a machine that can reach azdarar.am):
 *     node scraper/azdarar.ts check                     # can this host reach the site at all?
 *     node scraper/azdarar.ts search "Կվադրա Քոնսթրաքշն"
 *     node scraper/azdarar.ts verify [--all]            # every flagged company in the graph (or all)
 *     node scraper/azdarar.ts parse saved-page.html     # parse a page you saved by hand
 *
 * `verify` writes scraper/azdarar_notices.json, which connections.ts reads when building the graph:
 * a bankruptcy notice there confirms the company's status and is linked from its node.
 *
 * Endpoints:
 *     search   https://azdarar.am/hy/public-announcement/search-result/?query=…&page=N
 *     notice   https://azdarar.am/hy/public-announcement/view/<uuid>
 *
 * Results are table rows (`<tr class="list__result-table-drow" data-href="…/view/<uuid>">`) whose cells
 * are issuer, title, excerpt, attachments and publication date — there are no result links to follow.
 * www.azdarar.am now redirects to the same platform and personal-legal-old.azdarar.am only holds the
 * parking/police/taxi archives, so notices published before 2025-03-01 are not searchable here.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeHTML } from "entities";
import { loadOrdered, pyre } from "./eregister.ts";
import { request, writeText } from "./fetch.ts";
import { pyDumps, quote, today } from "./pycompat.ts";
import { htmlText, truthy } from "./textutil.ts";

/** Loose JSON as the notices are turned into. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = dirname(HERE);
export const GRAPH = join(ROOT, "web", "data", "connections.json");
export const OUT = join(HERE, "azdarar_notices.json");
export const CACHE = join(HERE, ".cache_azdarar");
/** Locations that tests point elsewhere (module exports can't be reassigned). */
export const paths = { graph: GRAPH, out: OUT, cache: CACHE };
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
/** Seconds between requests; `request` enforces fetch.ts's per-host interval, which is 1 s by default. */
export const DELAY = 1.0;
export const SEARCH = "https://azdarar.am/hy/public-announcement/search-result/?query=";
export const ROW = /<tr[^>]*class="[^"]*list__result-table-drow[^"]*"[^>]*data-href="([^"]+)"(.*?)<\/tr>/gsu;
export const CELL = /<td[^>]*>(.*?)<\/td>/gsu;
export const NEXT_PAGE = /<a[^>]+href="([^"]+page=\p{Nd}+)"[^>]*class="pagination__item__back-link/u;
export const MAX_PAGES = 5;
// what the notice says happened
export const DECLARED = pyre(/սնանկ\s+ճանաչ/iu);
export const BANKRUPTCY = /սնանկ|պարտապան/iu;
export const SELF_FILED = pyre(/ինքնակամ|սեփական\s+դիմում/iu);
export const QUOTED = /«([^»]{3,120})[»…]?/gu;

const _txt = htmlText;
const cpLen = (s: string) => [...s].length;

/** Fallback link that works from anywhere: the same notices as indexed by Google. */
export function googleSiteSearch(name: string): string {
  return "https://www.google.com/search?q=" + quote(`site:azdarar.am "${name}"`);
}

export function searchUrl(name: string): string {
  return SEARCH + quote(name);
}

/** Path of the cached page for a URL. */
export function _cacheFile(url: string): string {
  const slug = (url.split("://").slice(1).join("://") || url).replace(/[^\p{L}\p{N}_.-]+/gu, "_");
  return join(paths.cache, [...slug].slice(0, 150).join("") + ".html");
}

/**
 * GET with an on-disk cache. Returns "" when the host cannot be reached (that is the usual case
 * outside Armenia, and callers are expected to report it rather than fail).
 */
export async function fetch(url: string): Promise<string> {
  mkdirSync(paths.cache, { recursive: true });
  const cf = _cacheFile(url);
  if (existsSync(cf)) return readFileSync(cf, "utf8");
  try {
    const body = await request(url, { headers: { "User-Agent": UA, "Accept-Language": "hy,en;q=0.8" }, timeout: 45 });
    writeText(cf, body);
    return body;
  } catch (e) {
    process.stderr.write(`azdarar: ${url}: ${e instanceof Error ? e.message : e}\n`);
    return "";
  }
}

/** `urllib.parse.urljoin(base, href)` for the hrefs the site serves (absolute, protocol-relative, rooted or relative). */
export function urljoin(base: string, href: string): string {
  if (!href) return base;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return href;
  if (href.startsWith("//")) return base.slice(0, base.indexOf(":") + 1) + href;
  if (href.startsWith("/")) return new URL(base).origin + href;
  return new URL(href, base).href;
}

/**
 * Notices on a search-result page.
 *
 * Each result is a table row carrying the notice URL in data-href; its cells are issuer, title,
 * excerpt, attachments and publication date. The excerpt is kept because the company name and the
 * word "սնանկ" often appear there rather than in the title.
 */
export function parse(page: string, base = "https://azdarar.am"): Rec[] {
  const out: Rec[] = [];
  const seen = new Set<string>();
  for (const [, href, body] of page.matchAll(ROW)) {
    const url = urljoin(base, decodeHTML(href!));
    if (seen.has(url)) continue;
    seen.add(url);
    const cells = [...body!.matchAll(CELL)].map((c) => _txt(c[1]));
    while (cells.length < 5) cells.push("");
    out.push({ issuer: cells[0], title: cells[1], excerpt: cells[2], published: cells[4], url });
  }
  return out;
}

/** Notices mentioning `name`, following the result pagination. */
export async function search(name: string, maxPages = MAX_PAGES): Promise<Rec[]> {
  const found: Rec[] = [];
  let url: string | null = searchUrl(name);
  let pages = 0;
  while (url && pages < maxPages) {
    const page = await fetch(url);
    if (!page) break;
    for (const n of parse(page)) {
      n["found_via"] = url;
      found.push(n);
    }
    const nxt = NEXT_PAGE.exec(page);
    url = nxt ? decodeHTML(nxt[1]!) : null;
    pages += 1;
  }
  return found;
}

export function _says(notice: Rec, pattern: RegExp): boolean {
  return pattern.test(`${notice["title"] ?? ""} ${notice["excerpt"] ?? ""}`);
}

export function _key(s: string | null | undefined): string {
  return (s || "").toUpperCase().replace(/[^\p{L}\p{N}_]+/gu, "");
}

/**
 * Whether a result actually names this company.
 *
 * The site matches words, not phrases, so a search also returns unrelated notices, and a short
 * name is a substring of a longer one («Կվադրա Քոնսթրաքշն» inside «Դի Կվադրա Քոնսթրաքշն»).
 * Notices quote the company inside « », so the quoted name must match from its start; excerpts
 * are truncated, hence the prefix comparison. Text without any quoted name falls back to a plain
 * substring test.
 */
export function mentions(notice: Rec, name: string): boolean {
  const text = `${notice["title"] ?? ""} ${notice["excerpt"] ?? ""}`;
  const needle = _key(name);
  if (!needle) return false;
  const quoted = [...text.matchAll(QUOTED)].map((m) => _key(m[1]));
  if (quoted.length) return quoted.some((q) => q.startsWith(needle) || (needle.startsWith(q) && cpLen(q) >= 8));
  return _key(text).includes(needle);
}

/** The strongest statement the notices make about a bankruptcy. */
export function classify(notices: Rec[]): Rec | null {
  const declared = notices.filter((n) => _says(n, DECLARED));
  const related = notices.filter((n) => _says(n, BANKRUPTCY));
  if (declared.length) return { status: "declared", notice: declared[0], count: declared.length };
  if (related.length) {
    const status = related.some((n) => _says(n, SELF_FILED)) ? "self_declared" : "case";
    return { status, notice: related[0], count: related.length };
  }
  return null;
}

export async function reachable(): Promise<boolean> {
  return !!(await fetch("https://azdarar.am/hy/"));
}

function save(out: Map<string, Rec>): void {
  writeText(paths.out, pyDumps(out, { ensureAscii: false, indent: 1 }));
}

/**
 * Look up the companies the graph flags (or, with `everyCompany`, all of them) and store what the
 * bulletin says. With `everyCompany`, companies already checked are skipped, so a run can resume.
 */
export async function verify(everyCompany = false): Promise<number> {
  if (!existsSync(paths.graph)) {
    process.stderr.write("build the graph first: node scraper/connections.ts build\n");
    return 1;
  }
  if (!(await reachable())) {
    process.stderr.write(
      "azdarar.am is not reachable from this host — run this on a machine in Armenia " +
        "(the rest of the pipeline works without it; the site is linked, not required).\n");
    return 2;
  }
  const graph = JSON.parse(readFileSync(paths.graph, "utf8")) as { nodes: Rec[] };
  const out = new Map(existsSync(paths.out) ? ([...loadOrdered(readFileSync(paths.out, "utf8"))] as [string, Rec][]) : []);
  const todo = everyCompany
    ? graph.nodes.filter((n) => n["type"] === "company" && !out.has(n["tax_id"]))
    : graph.nodes.filter((n) => truthy(n["bankruptcy"]));
  process.stderr.write(`checking ${todo.length} companies on azdarar.am…\n`);
  let i = 0;
  for (const n of todo) {
    i++;
    const found = await search(n["label"]);
    const notices = found.filter((x) => mentions(x, n["label"]));
    const verdict = classify(notices);
    out.set(n["tax_id"], { name: n["label"], checked: today(), notices: notices.slice(0, 10), verdict });
    process.stderr.write(`  ${n["label"]}: ${notices.length} notice(s) of ${found.length} result(s)${verdict ? " → " + verdict["status"] : ""}\n`);
    if (i % 25 === 0) save(out);
  }
  save(out);
  const flagged = [...out.values()].filter((v) => truthy(v["verdict"])).length;
  process.stderr.write(`${paths.out.split("/").pop()}: ${out.size} companies, ${flagged} with a bankruptcy notice\n`);
  return 0;
}

/** Command line: `check`, `search NAME...`, `parse FILE`, `verify [--all]`; returns the exit code. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [cmd = "--help", ...rest] = argv;
  if (cmd === "check") {
    const ok = await reachable();
    console.log(ok ? "azdarar.am is reachable" : "azdarar.am is NOT reachable from this host");
    return ok ? 0 : 2;
  }
  if (cmd === "search" && rest.length) {
    console.log(pyDumps(await search(rest.join(" ")), { ensureAscii: false, indent: 1 }));
    return 0;
  }
  if (cmd === "parse" && rest.length) {
    console.log(pyDumps(parse(readFileSync(rest[0]!, "utf8")), { ensureAscii: false, indent: 1 }));
    return 0;
  }
  if (cmd === "verify") return verify(rest.includes("--all"));
  console.log(USAGE);
  return 1;
}

const USAGE = `Usage (on a machine that can reach azdarar.am):
    node scraper/azdarar.ts check                     # can this host reach the site at all?
    node scraper/azdarar.ts search "Կվադրա Քոնսթրաքշն"
    node scraper/azdarar.ts verify [--all]            # every flagged company in the graph (or all)
    node scraper/azdarar.ts parse saved-page.html     # parse a page you saved by hand
`;

if (import.meta.main) process.exitCode = await main();
