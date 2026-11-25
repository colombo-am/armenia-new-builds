/**
 * Fetching a cited page and judging whether it shows what it is cited for.
 *
 * The helpers the link audit (scraper/audit_links.py and audit_links_browser.py) is built on: a polite,
 * IRI-safe GET, a status classification, and a content check that looks for a project's names in three
 * languages, its street and house number, or its developer. A page that answers 200 but never mentions
 * the project is the failure a status check cannot see: a site that renames its slugs and serves its
 * home page instead of a 404.
 */
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { domainToASCII, fileURLToPath } from "node:url";
import { decodeHTML } from "entities";
import { pyRound, quote } from "./pycompat.ts";
import { pyStrip } from "./textutil.ts";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const PROJECTS = join(ROOT, "web", "data", "projects.json");
export const CONNECTIONS = join(ROOT, "web", "data", "connections.json");
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/128.0.0.0 Safari/537.36";
export const HOST_DELAY = 1.0;
export const TIMEOUT = 25;
export const MAX_BODY = 1_500_000;

type Dict = Record<string, any>;

/** Lowercase and drop everything but letters and digits, so punctuation and spacing cannot differ. */
export function squash(text: string | null | undefined): string {
  return (text || "").toLowerCase().replace(/[^0-9a-z԰-֏Ѐ-ӿ]+/g, "");
}

export const STOP = new Set(["residential", "complex", "house", "housing", "building", "buildings", "project", "street",
  "district", "yerevan", "armenia", "quarter", "new", "the", "and", "llc", "ltd", "residence",
  "բնակելի", "համալիր", "շենք", "փողոց", "երևան", "жилой", "комплекс", "дом", "улица", "ереван"]);

const WORDS = /[0-9a-z԰-֏Ѐ-ӿ]+/g;
const NOT_WORD = "(?<![\\p{L}\\p{N}_])";
const NOT_WORD_AFTER = "(?![\\p{L}\\p{N}_])";

/** Distinctive words of a name: the generic half of "X Residential Complex" says nothing. */
export function tokens(text: string | null | undefined): string[] {
  const words = (text || "").toLowerCase().match(WORDS) ?? [];
  return words.filter((w) => [...w].length >= 3 && !STOP.has(w));
}

/** Groups of words, any of which the right page should carry, strongest first. */
export function signals(p: Dict): [string, string[]][] {
  const out: [string, string[]][] = [];
  for (const field of ["title", "title_full", "title_am", "title_ru"]) {
    const t = tokens(p[field] || "");
    if (t.length) out.push([field, t]);
  }
  const first = ((p["address"] || "") as string).split(",")[0]!;
  const street = tokens(first.replace(/\p{Nd}+[/\-\p{Nd}]*/gu, " "));
  const house = [...first.matchAll(new RegExp(`${NOT_WORD}(\\p{Nd}{1,3})(?:[/\\-]\\p{Nd}+)?${NOT_WORD_AFTER}`, "gu"))].map((m) => m[1]!);
  if (street.length) out.push(["address", [...street, ...house.slice(0, 1)]]);
  const dev = tokens(p["developer"] || "");
  if (dev.length && p["developer"] !== "Unknown developer") out.push(["developer", dev]);
  return out;
}

/** Visible text plus embedded JSON; these sites ship their content in Next.js payloads. */
export function bodyText(html: string): string {
  let text = html.replace(/<(script|style)[^>]*>.*?<\/\1>/gis, " ");
  text = text.replace(/<[^>]+>/g, " ");
  const payload = [...html.matchAll(/<script[^>]*>(.*?)<\/script>/gis)].map((m) => m[1]).join(" ");
  return decodeHTML(text + " " + payload);
}

/** Whether `text` has fewer than `n` code points, without walking a megabyte page. */
function shorterThan(text: string, n: number): boolean {
  return text.length < n || (text.length < 2 * n && [...text].length < n);
}

/**
 * How well the page matches the project(s) it is cited for.
 *
 * Sites rename a project between catalogues ("Nor Avan Complex" vs "Nor Avan Residential Complex"),
 * so words are compared rather than whole strings: most of a name's distinctive words, or the street
 * plus house number, is a match; a few words is weak; nothing at all is a mismatch.
 */
export function contentVerdict(html: string, projects: Dict[], url = ""): Dict {
  const text = bodyText(html).toLowerCase() + " " + url.toLowerCase();
  if (shorterThan(text, 200)) return { content: "empty" };
  const words = new Set(text.match(WORDS) ?? []);
  let best: Dict = { content: "mismatch", checked_projects: projects.slice(0, 3).map((p) => p["id"]) };
  for (const p of projects) {
    for (const [field, group] of signals(p)) {
      const hits = group.filter((w) => words.has(w)).length;
      if (!hits) continue;
      const ratio = hits / group.length;
      if (ratio >= 0.6 || (field === "address" && hits >= 2)) {
        return { content: "match", matched: p["id"], matched_on: field, evidence: `${hits}/${group.length} words of ${field}` };
      }
      best = { content: "weak", matched: p["id"], matched_on: field, evidence: `${hits}/${group.length} words of ${field}` };
    }
  }
  return best;
}

const hostChain = new Map<string, Promise<unknown>>();
const hostLast = new Map<string, number>();
const seconds = () => performance.now() / 1000;

/** One request per host per second, so a slow site is never hit in parallel. */
export function polite(host: string): Promise<void> {
  const turn = (hostChain.get(host) ?? Promise.resolve()).then(async () => {
    const wait = HOST_DELAY - (seconds() - (hostLast.get(host) ?? -Infinity));
    if (wait > 0) await sleep((wait + Math.random() * 0.2) * 1000);
    hostLast.set(host, seconds());
  });
  hostChain.set(host, turn.catch(() => undefined));
  return turn;
}

export function classify(status: number | null, _error?: string | null): string {
  if (status === null) return "unreachable";
  if (status === 403 || status === 429) return "blocked";
  if (status === 404 || status === 410) return "missing";
  if (status >= 200 && status < 400) return "ok";
  return "error";
}

interface UrlParts {
  scheme: string;
  netloc: string;
  path: string;
  query: string;
}

/** `urllib.parse.urlsplit` (the fragment is dropped: nothing here sends one). */
function urlsplit(url: string): UrlParts {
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

/** `netloc.encode("idna")` for the host part, leaving credentials and port as they are. */
function idna(netloc: string): string {
  const at = netloc.lastIndexOf("@");
  const userinfo = at < 0 ? "" : netloc.slice(0, at + 1);
  const rest = at < 0 ? netloc : netloc.slice(at + 1);
  const port = /:[0-9]*$/.exec(rest)?.[0] ?? "";
  const host = port ? rest.slice(0, -port.length) : rest;
  const ascii = domainToASCII(host);
  if (!ascii && host) throw new Error(`label empty or too long: ${host}`);
  return userinfo + ascii + port;
}

/** Percent-encode an IRI: Armenian paths are common here and plain HTTP only speaks ASCII. */
export function encoded(url: string): string {
  const parts = urlsplit(url);
  const netloc = /^[\u0000-\u007f]*$/.test(parts.netloc) ? parts.netloc : idna(parts.netloc);
  let path = quote(parts.path, "/%:@!$&'()*+,;=~");
  const query = quote(parts.query, "=&%:/?+,;@");
  let out = path;
  if (netloc) {
    if (path && !path.startsWith("/")) path = "/" + path;
    out = "//" + netloc + path;
  }
  if (parts.scheme) out = parts.scheme + ":" + out;
  if (query) out += "?" + query;
  return out;
}

export interface FetchResult {
  status: number | null;
  final_url: string;
  ctype?: string;
  body?: string;
  bytes?: number;
  error?: string;
  dns?: boolean;
  ms: number;
}

const DNS_FAILURES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NODATA", "EAI_NONAME", "EAI_FAIL"]);

async function readUpTo(res: Response, limit: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  while (reader && total < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  await reader?.cancel().catch(() => undefined);
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return all.subarray(0, limit);
}

/**
 * GET like a browser (HEAD is rejected or faked by too many of these sites) and read up to `limit` bytes.
 *
 * `ctx` stands in for Python's `ssl.SSLContext` argument and is not used: certificates are always verified.
 * Returns status, final_url, ctype, body, bytes and ms; error when the request failed, and dns=true when the
 * host name no longer resolves (a domain that is gone, not a site that is down).
 */
export async function fetch(url: string, _ctx?: unknown, limit = 4096): Promise<FetchResult> {
  await polite(urlsplit(url).netloc);
  const target = encoded(url);
  const started = performance.now();
  const ms = () => pyRound(performance.now() - started);
  try {
    const res = await globalThis.fetch(target, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,image/*;q=0.8,*/*;q=0.7",
        "Accept-Language": "en,hy;q=0.8,ru;q=0.6",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT * 1000),
    });
    if (res.status < 200 || res.status > 299) {
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status, final_url: url, error: res.statusText, ms: ms() };
    }
    const body = await readUpTo(res, limit);
    return {
      status: res.status, final_url: res.redirected ? res.url : target, ctype: res.headers.get("Content-Type") ?? "",
      body: new TextDecoder("utf-8", { ignoreBOM: true }).decode(body), bytes: body.length, ms: ms(),
    };
  } catch (e) { // DNS, TLS, timeouts and resets all mean "cannot reach"
    const err = e as Error & { cause?: { code?: string; message?: string } };
    const detail = err.cause?.message ?? err.cause?.code;
    const res: FetchResult = { status: null, final_url: url, error: `${err.name}: ${pyStrip(err.message)}${detail ? ` (${detail})` : ""}`, ms: ms() };
    if (err.cause?.code && DNS_FAILURES.has(err.cause.code)) res.dns = true;
    return res;
  }
}
