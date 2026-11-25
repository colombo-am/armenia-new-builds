/**
 * Audit every link the map and analytics pages show, and publish a status per link for the UI.
 *
 * Two passes share one cache, scraper/link_audit.json:
 *
 * 1. This script fetches each link like a browser would and judges it: does it answer, and is it the
 *    page it is cited for — the project named on a source page, the case number on a court page, the
 *    tax ID or name on a registry page, the article title on a news page. It also catches soft 404s (a
 *    deep link that lands on the home page or a "not found" page), parked domains and YouTube videos
 *    whose owner disabled embedding.
 * 2. scraper/audit_links_browser.ts re-opens everything this pass could not settle (JavaScript-only
 *    pages, sites that block scripts, pages that did not name what they are cited for) in headless
 *    Chrome and judges the rendered page instead.
 *
 * `--export` (run by both passes at the end) writes web/data/link_status.json: one short status per
 * URL — ok, gone, changed or unverified, with a reason code — that both pages use to mark links.
 *
 * Usage:
 *     node scraper/audit_links.ts [--kinds source,website,social,video,evidence] [--only HOST]
 *                                 [--recheck] [--workers N]
 *     node scraper/audit_links.ts --export
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as azdarar from "./azdarar.ts";
import * as cu from "./check_urls.ts";
import { caseIndex } from "./datalex.ts";
import * as eregister from "./eregister.ts";
import { writeText } from "./fetch.ts";
import * as linkFixes from "./link_fixes.ts";
import { pyCompare, pyDumps, quote, today } from "./pycompat.ts";
import { PY_SPACE, pyStrip, truthy } from "./textutil.ts";

/** Loose JSON, as the project data is. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

export const ROOT = cu.ROOT;
export const CACHE = join(ROOT, "scraper", "link_audit.json");
export const STATUS = join(ROOT, "web", "data", "link_status.json");
/** Locations tests and parity runs point elsewhere (module exports can't be reassigned). */
export const paths = {
  cache: CACHE, status: STATUS, projects: cu.PROJECTS, connections: cu.CONNECTIONS,
  connectionsRaw: eregister.RAW, register: eregister.OUT, notices: azdarar.OUT,
};
export const LINK_KINDS = ["source", "website", "social", "video", "evidence"] as const;
export const KINDS = [...LINK_KINDS, "image"] as const;

const W = "[\\p{L}\\p{N}_]";
const YT = /(?:v=|youtu\.be\/|embed\/|shorts\/|live\/)([\p{L}\p{N}_-]{11})/u;
export const PARKED = new RegExp("domain (?:is|may be) for sale|buy this domain|this domain has expired|parked (?:free|domain)|" +
  "sedoparking|hugedomains|dan\\.com|account suspended|default web site page|welcome to nginx|" +
  "it works!|index of /", "iu");
export const NOT_FOUND = /<title[^>]*>[^<]*(?:404|not found|page not found|не найден|չի գտնվել|էջը գոյություն չունի)[^<]*<\/title>/iu;
const HOME = new RegExp(`^(?:/?(?:(?:hy|am|en|ru|arm|eng|rus)/?)?(?:home/?|index\\.${W}+)?)$`, "u");
const SPACES = new RegExp(`[${PY_SPACE}]+`, "gu");

/** One URL and everything the right page for it should carry. */
export interface Entry {
  kinds: Set<string>;
  projects: Map<string, Rec>;
  expect: Set<string>;
  who: Set<string>;
  soft: boolean;
}
export type Entries = Map<string, Entry>;
/** The cache: url -> the audit record of that link. */
export type Cache = Map<string, Rec>;

export function newEntry(): Entry {
  return { kinds: new Set(), projects: new Map(), expect: new Set(), who: new Set(), soft: false };
}

const orEmpty = <T>(v: T | null | undefined): any => (truthy(v) ? v : {});
const orList = (v: unknown): any[] => (truthy(v) ? (v as any[]) : []);

/** The first `n` code points of `s` (Python slices count code points, JS counts UTF-16 units). */
function head(s: string, n: number): string {
  return s.length <= n ? s : Array.from(s.slice(0, 2 * n)).slice(0, n).join("");
}

/** Whether `s` has fewer than `n` code points. */
function shorterThan(s: string, n: number): boolean {
  return s.length < n || (s.length < 2 * n && [...s].length < n);
}

interface UrlParts {
  scheme: string;
  netloc: string;
  path: string;
  query: string;
}

/** `urllib.parse.urlsplit` (the fragment is dropped: nothing here reads one). */
export function urlsplit(url: string): UrlParts {
  url = url.replace(/^[\u0000- ]+/, "").replace(/[\t\r\n]/g, "");
  let scheme = "";
  const sm = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url);
  if (sm) {
    scheme = sm[1]!.toLowerCase();
    url = url.slice(sm[0].length);
  }
  let netloc = "";
  if (url.startsWith("//")) {
    const end = url.slice(2).search(/[/?#]/);
    netloc = end < 0 ? url.slice(2) : url.slice(2, 2 + end);
    url = end < 0 ? "" : url.slice(2 + end);
  }
  url = url.split("#")[0]!;
  const q = url.indexOf("?");
  return { scheme, netloc, path: q < 0 ? url : url.slice(0, q), query: q < 0 ? "" : url.slice(q + 1) };
}

/**
 * Register a URL under a kind, with the project(s) and strings the right page should carry.
 *
 * soft: the expected strings are our own paraphrase (an English title for an Armenian article), so a
 * page that does not carry them is "not verified" rather than "changed".
 */
export function add(entries: Entries, url: unknown, kind: string,
  { project = null, expect = null, who = "", soft = false }: { project?: Rec | null; expect?: unknown[] | null; who?: string; soft?: boolean } = {}): void {
  if (typeof url !== "string" || !url.startsWith("http") || url.includes("google.com/search")) return;
  let e = entries.get(url);
  if (!e) entries.set(url, (e = newEntry()));
  e.kinds.add(kind);
  e.soft = e.soft || soft;
  if (truthy(project)) e.projects.set(project!["id"], project!);
  for (const x of expect ?? []) if (truthy(x)) e.expect.add(x as string);
  if (who) e.who.add(who);
}

export function collectProjects(entries: Entries, projects: Rec[]): void {
  for (const p of projects) {
    for (const url of [p["source_url"], ...orList(p["sources"]).map((s) => s["url"])]) add(entries, url, "source", { project: p });
    for (const f of ["website", "developer_website"]) add(entries, p[f], "website", { project: p });
    for (const v of Object.values(orEmpty(p["social"]))) add(entries, v, "social", { project: p });
    for (const v of orList(p["videos"])) add(entries, v, "video", { project: p });
    for (const v of orList(p["images"])) add(entries, v, "image", { project: p });
    for (const f of ["price_verification", "location_check", "stage_check"]) add(entries, orEmpty(p[f])["evidence_url"], "evidence", { project: p });
    collectResearch(entries, p);
  }
}

export function collectResearch(entries: Entries, p: Rec): void {
  const r = orEmpty(orEmpty(p["developer_rep"])["research"]);
  const who = truthy(p["developer_group"]) ? p["developer_group"] : "";
  const entities = orList(r["legal_entities"]);
  const names = [who, ...entities.flatMap((e) => [e["name_hy"], e["name_en"]])];
  for (const e of entities) {
    const ids = [e["tax_id"], e["name_hy"], e["name_en"]];
    add(entries, e["registry_url"], "evidence", { expect: ids, who });
    add(entries, e["source_url"], "evidence", { expect: ids, who });
  }
  for (const k of orList(r["notable_cases"])) add(entries, k["url"], "evidence", { expect: [k["case_number"]], who });
  for (const group of ["news_issues", "positives"]) {
    for (const item of orList(r[group])) add(entries, item["url"], "evidence", { expect: [item["title"], ...names], who, soft: true });
  }
  for (const item of orList(r["verify_links"])) add(entries, item["url"], "evidence", { who });
}

export function collectConnections(entries: Entries): void {
  if (!existsSync(paths.connections)) return;
  const graph = JSON.parse(readFileSync(paths.connections, "utf8"));
  for (const n of graph["nodes"]) {
    const label = truthy(n["label"]) ? n["label"] : "";
    const ids = [label, n["tax_id"]];
    for (const src of orList(n["sources"])) add(entries, src["url"], "evidence", { expect: ids, who: label });
    const bank = orEmpty(n["bankruptcy"]);
    for (const c of [...orList(n["cases"]), ...orList(bank["cases"])]) add(entries, c["url"], "evidence", { expect: [c["case_number"]], who: label });
    for (const src of orList(bank["sources"])) add(entries, src["url"], "evidence", { expect: ids, who: label });
    add(entries, orEmpty(bank["notice"])["url"], "evidence", { expect: ids, who: label });
    add(entries, bank["confirmed_by"], "evidence", { expect: ids, who: label });
  }
  for (const e of graph["edges"]) add(entries, e["evidence"], "evidence", { who: truthy(e["kind"]) ? e["kind"] : "" });
  for (const src of orList(orEmpty(graph["meta"])["sources"])) add(entries, src["url"], "evidence", { who: "meta" });
}

/** Every URL either page shows, with what the right page for it should say. */
export function collect(): Entries {
  const entries: Entries = new Map();
  collectProjects(entries, JSON.parse(readFileSync(paths.projects, "utf8"))["projects"]);
  collectConnections(entries);
  return entries;
}

/** A deep link that redirected to the site root is a soft 404 — the reader sees the wrong page. */
export function landedHome(url: string, final: string): boolean {
  const a = urlsplit(url);
  const b = urlsplit(final);
  const deep = !HOME.test(a.path || "/") || truthy(a.query);
  return deep && HOME.test(b.path || "/") && !b.query;
}

const reEscape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** Does the page carry any of the identifiers (case no., tax id, title) it is cited for? */
export function expectVerdict(text: string, expect: Set<string>): Rec {
  const flat = cu.squash(text);
  const lower = text.toLowerCase();
  for (const x of expect) {
    const s = cu.squash(x);
    const n = [...s].length;
    if (n >= 5 && flat.includes(s)) return { content: "match", matched_on: x };
    // a short name ("ԱՍՌ") would match inside any word, so it must stand as a word of its own
    if (n >= 2 && n < 5 && new RegExp(`(?<!${W})${reEscape(pyStrip(x).toLowerCase())}(?!${W})`, "u").test(lower)) {
      return { content: "match", matched_on: x };
    }
  }
  for (const x of expect) {
    const words = cu.tokens(x);
    if (words.length >= 2 && words.filter((w) => flat.includes(w)).length / words.length >= 0.6) return { content: "match", matched_on: x };
  }
  return { content: "mismatch", expected: [...expect].sort(pyCompare).slice(0, 4) };
}

/** Soft-404, parked and content checks on a page that answered. Shared with the browser pass. */
export function judgePage(url: string, e: Entry, html: string, finalUrl: string): Rec {
  const res: Rec = {};
  if (landedHome(url, finalUrl)) res["page"] = "redirected_home";
  else if (NOT_FOUND.test(head(html, 20000))) res["page"] = "not_found_page";
  const text = cu.bodyText(html);
  if (PARKED.test(head(text, 200000)) && shorterThan(text, 20000)) res["page"] = "parked_or_placeholder";
  const byProject = e.projects.size > 0 && (e.kinds.has("source") || e.kinds.has("website") || e.expect.size === 0);
  if (shorterThan(text.replace(SPACES, ""), 200)) res["content"] = "js_rendered";
  else if (byProject) Object.assign(res, cu.contentVerdict(html, [...e.projects.values()], url));
  else if (e.expect.size) {
    Object.assign(res, expectVerdict(text, e.expect));
    if (res["content"] === "mismatch" && e.soft) res["content"] = "weak";
  }
  return res;
}

/** The panel embeds YouTube in an iframe: oEmbed 200 means public and embeddable. */
export async function youtube(url: string, ctx?: unknown): Promise<Rec> {
  const vid = YT.exec(url);
  const probe = `https://www.youtube.com/oembed?format=json&url=${quote("https://www.youtube.com/watch?v=" + vid![1], "")}`;
  const r = await cu.fetch(probe, ctx);
  const verdicts: Record<number, string> = { 200: "ok", 401: "not_embeddable", 403: "not_embeddable", 404: "missing", 400: "missing" };
  const verdict = r.status === null ? "unreachable" : (verdicts[r.status] ?? "error");
  return { status: r.status, verdict };
}

export async function audit(url: string, e: Entry, ctx?: unknown): Promise<Rec> {
  let res: Rec;
  if (e.kinds.has("video") && YT.test(url) && (url.includes("youtube") || url.includes("youtu.be"))) {
    res = await youtube(url, ctx);
  } else {
    const full = ["source", "website", "evidence", "social"].some((k) => e.kinds.has(k));
    const r = await cu.fetch(url, ctx, full ? cu.MAX_BODY : 4096);
    res = { status: r.status, final_url: r.final_url, verdict: r.dns ? "dns" : cu.classify(r.status, r.error) };
    if (r.error) res["error"] = r.error;
    if (res["verdict"] === "ok") {
      if (e.kinds.size === 1 && e.kinds.has("image")) {
        // S3 buckets serve images as octet-stream and browsers still show them; an HTML page is not an image.
        if ((r.ctype ?? "").includes("html")) res["verdict"] = "not_image";
      } else {
        Object.assign(res, judgePage(url, e, r.body ?? "", r.final_url));
      }
    }
  }
  Object.assign(res, {
    kinds: [...e.kinds].sort(pyCompare), projects: [...e.projects.keys()].sort(pyCompare).slice(0, 5), n_projects: e.projects.size,
    who: [...e.who].sort(pyCompare).slice(0, 3), checked: today(),
  });
  return res;
}

/**
 * `ThreadPoolExecutor.map` as an async generator: at most `limit` calls in flight, results yielded in
 * input order (a later result waits for the earlier ones).
 */
export async function* poolMap<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): AsyncGenerator<R> {
  const tasks = items.map(() => Promise.withResolvers<R>());
  tasks.forEach((t) => t.promise.catch(() => undefined));
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i]!).then(tasks[i]!.resolve, tasks[i]!.reject);
    }
  };
  for (let w = 0; w < Math.min(limit, items.length); w++) void worker();
  for (const t of tasks) yield await t.promise;
}

/** Fisher-Yates with a fixed seed (the spread across hosts matters, not Python's exact order). */
function shuffled<T>(items: T[], seed = 0): T[] {
  let s = (seed + 0x9e3779b9) >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export interface Args {
  kinds: string;
  only?: string | undefined;
  recheck: boolean;
  workers: number;
  export: boolean;
}

export async function run(args: Args): Promise<void> {
  const entries = collect();
  const kinds = new Set(args.kinds.split(","));
  // --recheck re-tests the selected URLs only; results for every other URL stay in the cache.
  const cache = loadCache();
  const skip = crawledRecords();
  const todo = [...entries].filter(([u, e]) => [...e.kinds].some((k) => kinds.has(k)) && (!args.only || urlsplit(u).netloc.includes(args.only))
    && (args.recheck || !cache.has(u)) && !skip.has(u)).map(([u]) => u);
  const order = shuffled(todo); // spread hosts across workers; each host is throttled to 1 req/s
  const byKind = new Map<string, number>();
  for (const u of order) for (const k of entries.get(u)!.kinds) byKind.set(k, (byKind.get(k) ?? 0) + 1);
  console.log(`${entries.size} distinct URLs shown; ${order.length} to check ${pyRepr(byKind)}`);
  let i = 0;
  for await (const res of poolMap(order, args.workers, (u) => audit(u, entries.get(u)!))) {
    cache.set(order[i]!, res);
    i++;
    if (i % 200 === 0) {
      console.log(`  ${i}/${order.length}`);
      save(cache);
    }
  }
  save(cache);
  exportStatus(entries, cache);
}

/** `repr()` of a dict of counts, the way the Python log prints it. */
export function pyRepr(counts: Map<string, number>): string {
  return `{${[...counts].map(([k, v]) => `'${k}': ${v}`).join(", ")}}`;
}

export function loadCache(): Cache {
  return existsSync(paths.cache) ? new Map(Object.entries(JSON.parse(readFileSync(paths.cache, "utf8")))) : new Map();
}

export function save(cache: Cache): void {
  writeText(paths.cache, pyDumps(cache, { ensureAscii: false, separators: [",", ":"] }));
}

const SEARCH = /[?&](?:query|q|search|s)=/i;

/**
 * Collapse one audit record (browser verdict first) into [ok|gone|changed|unverified, reason].
 *
 * A search page that lists results without visibly naming what it was searched for may still hold it
 * in the full text behind a truncated excerpt, so that is "not verified", not "changed".
 */
export function statusOf(r: Rec, url: string): [string, string] {
  const b = orEmpty(r["browser"]);
  const v = truthy(b["verdict"]) ? b["verdict"] : r["verdict"];
  const src = truthy(b) ? b : r;
  const page = src["page"];
  const content = src["content"];
  if (v === "captcha" || v === "login") return ["unverified", v];
  if (v === "dns" || v === "unreachable") return ["gone", v];
  if (v === "missing") return ["gone", "404"];
  if (v === "not_embeddable") return ["changed", "noembed"];
  if (v === "blocked" || v === "error") {
    return ["unverified", v === "blocked" || [400, 403, 429].includes(r["status"]) ? "blocked" : "error"];
  }
  if (content === "noresults") return ["changed", "noresults"];
  if (page === "parked_or_placeholder") return ["gone", "parked"];
  if (page === "redirected_home") return ["changed", "home"];
  if (page === "not_found_page") return ["changed", "404"];
  if (content === "mismatch") return SEARCH.test(url) ? ["unverified", "weak"] : ["changed", "mismatch"];
  if (content === "weak") return ["unverified", "weak"];
  if (content === "js_rendered" || content === "empty") return ["unverified", "js"];
  return ["ok", ""];
}

/** The published verdicts: url -> [status, reason, checked]; a verified link is ["ok", "", ""]. */
export function readStatus(): Map<string, [string, string, string]> {
  if (!existsSync(paths.status)) return new Map();
  const links: Record<string, string> = JSON.parse(readFileSync(paths.status, "utf8"))["links"];
  const out = new Map<string, [string, string, string]>();
  for (const [u, v] of Object.entries(links)) {
    const [status = "", reason = "", ...rest] = v.split(":");
    out.set(u, [status, reason, rest.join(":")]); // str.split(":", 2): the third field keeps any further colons
  }
  return out;
}

/** case_number -> case_id from every datalex search result we hold: the reputation research cache
 * and the rows the connections crawl stored in connections_raw.json. */
export function courtIndex(): Map<string, string> {
  const index = new Map<string, string>(Object.entries(caseIndex()).map(([num, hit]) => [num, String(hit.case_id)]));
  const raw = existsSync(paths.connectionsRaw) ? JSON.parse(readFileSync(paths.connectionsRaw, "utf8")) : {};
  for (const rows of Object.values(orEmpty(raw["bankruptcy"])) as Rec[][]) {
    for (const c of rows) if (truthy(c["case_number"]) && truthy(c["case_id"]) && !index.has(c["case_number"])) index.set(c["case_number"], String(c["case_id"]));
  }
  return index;
}

/** `parse_qs(urlsplit(url).query).get("case_id", [None])[0]`: the first non-blank value. */
function caseIdOf(url: string): string | null {
  return new URLSearchParams(urlsplit(url).query).getAll("case_id").find((v) => v !== "") ?? null;
}

/**
 * datalex case links checked against the court's own search results, without loading the site.
 *
 * datalex puts every case page behind a captcha, so a script or a browser only ever sees that. The
 * links are built from the case_id in datalex's search results, so a link is right when that id
 * belongs to the case number shown next to it. Readers still solve the captcha to open it.
 */
export function courtRecords(entries: Entries): Map<string, boolean> {
  const index = courtIndex();
  const out = new Map<string, boolean>();
  for (const [url, e] of entries) {
    const caseId = url.includes("datalex.am") ? caseIdOf(url) : null;
    if (caseId && e.expect.size) out.set(url, [...e.expect].some((num) => index.get(num) === caseId));
  }
  return out;
}

/** Register and bulletin pages our own crawlers just read and parsed (scraper/eregister.ts,
 * scraper/azdarar.ts): a company page and its owner declarations, and the notices that name a
 * company. They were fetched and matched when the graph was built, so they need no second fetch. */
export function crawledRecords(): Set<string> {
  const urls = new Set<string>();
  if (existsSync(paths.register)) {
    for (const rec of Object.values(JSON.parse(readFileSync(paths.register, "utf8"))) as Rec[]) {
      if (truthy(rec["url"])) urls.add(rec["url"]);
      for (const d of orList(rec["declarations"])) if (truthy(d["owners"])) urls.add(d["url"]);
    }
  }
  if (existsSync(paths.notices)) {
    for (const rec of Object.values(JSON.parse(readFileSync(paths.notices, "utf8"))) as Rec[]) {
      for (const n of orList(rec["notices"])) if (truthy(n["url"])) urls.add(n["url"]);
    }
  }
  return urls;
}

/** Write web/data/link_status.json for the pages: every shown link, with its status (`export` in Python). */
export function exportStatus(entries?: Entries | null, cache?: Cache | null): void {
  entries ??= collect();
  cache ??= loadCache();
  const links = new Map<string, string>();
  const counts = new Map<string, number>();
  const court = courtRecords(entries);
  // checked by hand, or read and parsed by our own register and bulletin crawlers
  const trusted = new Set([...Object.entries(linkFixes.load()).filter(([, fix]) => truthy(fix["verified"])).map(([u]) => u), ...crawledRecords()]);
  for (const [url, e] of entries) {
    if (![...e.kinds].some((k) => (LINK_KINDS as readonly string[]).includes(k))) continue;
    const r = cache.get(url);
    let status: string;
    let reason: string;
    if (court.has(url)) [status, reason] = court.get(url) ? ["ok", ""] : ["changed", "mismatch"];
    else if (trusted.has(url)) [status, reason] = ["ok", ""];
    else [status, reason] = r ? statusOf(r, url) : ["unverified", "unchecked"];
    counts.set(status, (counts.get(status) ?? 0) + 1);
    const checked = String(
      (truthy(r?.["browser"]) ? r!["browser"]["checked"] : undefined) || r?.["checked"] || "",
    ).slice(0, 10);
    links.set(url, status === "ok" ? "ok" : `${status}:${reason}:${checked}`);
  }
  writeText(paths.status, pyDumps({ generated: today(), links }, { ensureAscii: false, separators: [",", ":"] }));
  console.log(`web/data/link_status.json: ${links.size} links ${pyRepr(counts)}`);
}

/** Command line; returns the exit code. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      kinds: { type: "string", default: LINK_KINDS.join(",") }, only: { type: "string" },
      recheck: { type: "boolean", default: false }, workers: { type: "string", default: "16" },
      export: { type: "boolean", default: false },
    },
  });
  if (values.export) exportStatus();
  else await run({ kinds: values.kinds!, only: values.only, recheck: values.recheck!, workers: Number(values.workers), export: false });
  return 0;
}

if (import.meta.main) process.exitCode = await main();
