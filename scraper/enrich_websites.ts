/**
 * Enrich projects from their official websites (meta description, images, videos, contacts).
 *
 * Reads web/data/karucapatoxic.json and scraper/extra_sources.json, visits each distinct
 * project/developer website once, and writes scraper/website_enrichment.json keyed by URL.
 *
 * Python's `\s`, `\d`, `\w` and `\b` are Unicode-aware, so the patterns spell them out
 * (`PY_SPACE`, `\p{Nd}`, `[\p{L}\p{N}_]`, lookarounds); case-insensitive patterns use `iu`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { escapeRe, pySlice, unescape, urljoin, urlparse } from "./extra_sources.ts";
import { writeText } from "./fetch.ts";
import { type Json, mapPool } from "./karucapatoxic.ts";
import { pyCompare, pyDumps } from "./pycompat.ts";
import { PY_SPACE, pyStrip, truthy } from "./textutil.ts";

const ROOT = import.meta.dirname;
/** Where the inputs, the output and the page cache live; tests point them at a temporary directory. */
export const PATHS = { root: ROOT, data: join(ROOT, "..", "web", "data"), out: join(ROOT, "website_enrichment.json"), cache: join(ROOT, ".cache_web") };
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36";
export const SKIP_HOSTS = ["facebook.com", "instagram.com", "t.me", "google.com", "list.am", "dignisi.am", "hsbc.am", "karucapatoxic.am"];
export const MAX_BYTES = 3_000_000;

const SP = PY_SPACE;
const WORD = String.raw`[\p{L}\p{N}_]`;
const SPACE_RUN = new RegExp(`[${SP}]+`, "gu");
const isDict = (v: unknown): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An open HTTP answer: final URL, `Content-Type`, and a reader for at most `max` body bytes. */
export interface Answer {
  url: string;
  contentType: string | null;
  read(max: number): Promise<Uint8Array>;
}

/** The network behind `fetch`; tests replace `transport.open`. A 4xx/5xx answer or network error rejects. */
export const transport = {
  async open(url: string, headers: Record<string, string>, timeout: number): Promise<Answer> {
    const res = await globalThis.fetch(url, { headers, signal: AbortSignal.timeout(timeout * 1000), redirect: "follow" });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP Error ${res.status}`);
    }
    return {
      url: res.url,
      contentType: res.headers.get("content-type"),
      async read(max) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = res.body?.getReader();
        while (reader && size < max) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          size += value.length;
        }
        await reader?.cancel();
        return Buffer.concat(chunks).subarray(0, max);
      },
    };
  },
};

/** The `charset` parameter of a Content-Type value, lower-cased (`Message.get_content_charset`). */
export function contentCharset(contentType: string | null): string | null {
  const m = /;[\s]*charset[\s]*=[\s]*(?:"([^"]*)"|([^;\s]*))/i.exec(contentType ?? "");
  return m ? (m[1] ?? m[2] ?? "").toLowerCase() || null : null;
}

const LATIN1 = new Set(["iso88591", "latin1", "latin", "l1", "8859", "cp819", "ibm819", "isoir100", "iso8859", "csisolatin1"]);
const ASCII = new Set(["ascii", "usascii", "646", "us", "cp367", "ibm367", "iso646us", "ansix3.41968"]);

/**
 * `raw.decode(label, errors="replace")`: Python reads latin-1 byte for byte and ascii as "?"-free U+FFFD,
 * where the WHATWG labels of the same names mean windows-1252; a BOM is kept (only `utf-8-sig` drops it).
 * Throws `RangeError` for a label Python would reject with `LookupError`.
 */
export function decodeBody(raw: Uint8Array, label: string): string {
  const key = label.toLowerCase().replace(/[-_ ]/g, "");
  if (LATIN1.has(key)) return Buffer.from(raw).toString("latin1");
  if (ASCII.has(key)) return Buffer.from(raw).toString("latin1").replace(/[\x80-\xff]/g, "\ufffd");
  return new TextDecoder(label, { ignoreBOM: true }).decode(raw);
}

/** `[final_url, html]` or null; cached on disk, never throws on network errors. */
export async function fetch(url: string): Promise<[string, string] | null> {
  const cf = join(PATHS.cache, url.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 180) + ".json");
  if (existsSync(cf)) {
    const d = JSON.parse(readFileSync(cf, "utf8"));
    return truthy(d.html) ? [d.url, d.html] : null;
  }
  let result: [string, string] | null = null;
  try {
    const headers = { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "en,hy;q=0.8,ru;q=0.6" };
    const answer = await transport.open(url, headers, 20);
    if ((answer.contentType || "html").includes("html")) {
      const raw = await answer.read(MAX_BYTES);
      result = [answer.url, decodeBody(raw, contentCharset(answer.contentType) || "utf-8")];
    }
  } catch (e) {
    console.error(`  ! ${url}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  writeText(cf, pyDumps({ url: result ? result[0] : url, html: result ? result[1] : "" }));
  return result;
}

/** The first non-empty `content` of a `<meta>` tag whose property/name is one of `names`, entities decoded. */
export function meta(doc: string, ...names: string[]): string | null {
  for (const n of names) {
    const e = escapeRe(n);
    for (const pat of [
      String.raw`<meta[^>]+(?:property|name)=["']${e}["'][^>]*content=["']([^"']+)`,
      String.raw`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${e}["']`,
    ]) {
      const m = new RegExp(pat, "iu").exec(doc);
      if (m && pyStrip(m[1]!)) return unescape(pyStrip(m[1]!));
    }
  }
  return null;
}

const SKIPPED_BLOCK = /<(script|style|noscript|svg|nav|header|footer)[^>]*>.*?<\/\1>/gisu;
const TEXT_ISSUES = /cookie|copyright|©|all rights reserved/iu;

/** The first paragraphs of real prose (80+ chars), cut at a word boundary within `limit` chars. */
export function visibleParagraphs(doc: string, limit = 700): string | null {
  const body = doc.replace(SKIPPED_BLOCK, " ");
  const paras: string[] = [];
  let total = 0;
  for (const m of body.matchAll(/<p[^>]*>(.*?)<\/p>/gisu)) {
    const t = pyStrip(unescape(m[1]!.replace(/<[^>]+>/gu, " ")).replace(SPACE_RUN, " "));
    if (Array.from(t).length >= 80 && !TEXT_ISSUES.test(t)) {
      paras.push(t);
      total += Array.from(t).length;
    }
    if (total >= limit) break;
  }
  const text = paras.join(" ");
  if (Array.from(text).length > limit) {
    const cut = pySlice(text, 0, limit);
    const i = cut.lastIndexOf(" ");
    return (i < 0 ? cut : cut.slice(0, i)) + "…";
  }
  return text || null;
}

const SOCIAL: [string, RegExp][] = [
  ["facebook", new RegExp(String.raw`facebook\.com/(?!sharer|share|dialog|tr(?!${WORD})|plugins)[\p{L}\p{N}_.\-/?=]+`, "iu")],
  ["instagram", new RegExp(String.raw`instagram\.com/[\p{L}\p{N}_.\-]+`, "iu")],
  ["telegram", new RegExp(String.raw`t\.me/[\p{L}\p{N}_\-]+`, "iu")],
  ["youtube", new RegExp(String.raw`youtube\.com/(?:@|channel/|c/|user/)[\p{L}\p{N}_\-]+`, "iu")],
  ["tiktok", new RegExp(String.raw`tiktok\.com/@[\p{L}\p{N}_.\-]+`, "iu")],
  ["linkedin", new RegExp(String.raw`linkedin\.com/company/[\p{L}\p{N}_\-]+`, "iu")],
];
const YOUTUBE_URL = new RegExp(String.raw`https?://(?:www\.)?(?:youtube\.com/(?:watch\?v=|embed/|shorts/)|youtu\.be/)[\p{L}\p{N}_-]{11}`, "gu");
const YOUTUBE_ID = new RegExp(String.raw`(?:youtube(?:-nocookie)?\.com/(?:watch\?v=|embed/|shorts/)|youtu\.be/)([\p{L}\p{N}_-]{11})`, "u");
const digitsOnly = (s: string): string => s.replace(/[^\p{Nd}+]/gu, "");

/**
 * Description, image, videos, social links and contacts of a website (its root page when the URL itself
 * is unreadable), or null. Links are visited in document order, so when a page has several links of
 * one kind the first wins (the Python set made that choice arbitrary).
 */
export async function extract(url: string): Promise<Json | null> {
  let got = await fetch(url);
  const parts = urlparse(url);
  const root = `${parts.scheme}://${parts.netloc}/`;
  if (!got && url.replace(/\/+$/, "") !== root.replace(/\/+$/, "")) got = await fetch(root);
  if (!got) return null;
  const [final, doc] = got;
  const links = [...new Set([...doc.matchAll(/(?:href|src)=["']([^"']+)/giu)].map((m) => unescape(m[1]!)))];
  const videos = new Set<string>();
  for (const h of [...new Set([...links, ...(doc.match(YOUTUBE_URL) ?? [])])]) {
    const m = YOUTUBE_ID.exec(h);
    if (m) videos.add(`https://www.youtube.com/watch?v=${m[1]}`);
    else if (/vimeo\.com\/(?:video\/)?\p{Nd}+/u.test(h)) videos.add(h.startsWith("http") ? h : "https:" + h);
  }
  const social: Record<string, string> = {};
  for (const h of links) {
    for (const [key, pat] of SOCIAL) {
      if (!(key in social) && pat.test(h) && h.startsWith("http")) social[key] = h;
    }
  }
  const phones = [...new Set(links.filter((h) => h.toLowerCase().startsWith("tel:") && Array.from(h.replace(/\P{Nd}/gu, "")).length >= 8).map((h) => digitsOnly(h.slice(4))))].sort(pyCompare);
  const emails = [...new Set(links.filter((h) => h.toLowerCase().startsWith("mailto:") && h.includes("@")).map((h) => pyStrip(h.slice(7).split("?")[0]!).toLowerCase()))].sort(pyCompare);
  const ogImg = meta(doc, "og:image", "twitter:image");
  const title = meta(doc, "og:title") || (/<title[^>]*>(.*?)<\/title>/isu.exec(doc)?.[1] ?? null);
  return {
    final_url: final,
    title: title ? pyStrip(unescape(title.replace(SPACE_RUN, " "))) : null,
    description: meta(doc, "og:description", "description", "twitter:description"),
    text: visibleParagraphs(doc),
    image: ogImg ? urljoin(final, ogImg) : null,
    videos: [...videos].sort(pyCompare).slice(0, 6),
    social,
    phones: phones.slice(0, 5),
    emails: emails.filter((e) => !e.endsWith(".png") && !e.endsWith(".jpg")).slice(0, 3),
  };
}

/** Distinct website addresses found in the project files, minus social networks and the sources themselves. */
export function candidateUrls(): string[] {
  const projects = readdirSync(PATHS.root).filter((n) => n.startsWith("developer_projects") && n.endsWith(".json")).sort(pyCompare);
  const sources = [join(PATHS.data, "karucapatoxic.json"), join(PATHS.root, "extra_sources.json"), ...projects.map((n) => join(PATHS.root, n))];
  const urls = new Set<string>();
  for (const src of sources) {
    if (!existsSync(src)) continue;
    for (const p of JSON.parse(readFileSync(src, "utf8")) as Json[]) {
      if (!isDict(p)) continue;
      for (const u of [p.website, p.developer_website, p.developer_url]) {
        if (typeof u === "string" && u.startsWith("http")) {
          const host = urlparse(u).netloc.toLowerCase();
          if (host && !SKIP_HOSTS.some((s) => host.endsWith(s))) urls.add(u.split("#")[0]!);
        }
      }
    }
  }
  return [...urls].sort(pyCompare);
}

export async function main(): Promise<number> {
  const urls = candidateUrls();
  console.error(`${urls.length} websites to enrich`);
  const results = await mapPool(urls, 6, extract);
  const ok = new Map(urls.flatMap((u, i): [string, Json][] => (results[i] ? [[u, results[i]]] : [])));
  writeText(PATHS.out, pyDumps(ok, { ensureAscii: false, indent: 1 }));
  console.error(`enriched ${ok.size}/${urls.length} -> ${PATHS.out}`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
