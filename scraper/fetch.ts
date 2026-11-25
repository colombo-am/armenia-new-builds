/**
 * HTTP and file helpers shared by the scrapers: polite requests, a disk cache and atomic JSON writes.
 *
 * Every request sends the project's user agent, waits `MIN_INTERVAL` seconds (or the host's entry in
 * `INTERVALS`) between requests to the same host, and retries connection errors, 429 and 5xx answers
 * with a growing pause (honouring `Retry-After`).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const UA = "colombo-am-research/0.1 (+https://github.com/colombo-am)";
export const MIN_INTERVAL = 1.0;
export const RETRIES = 4;
/** host -> seconds between requests, overriding MIN_INTERVAL */
export const INTERVALS: Record<string, number> = {};
const last = new Map<string, number>();
const SAFE = new Set(":/?&=%#+,;@!$'()*~[]_.-");

/** A source did not give a usable answer after retries. */
export class Unreadable extends Error {
  override name = "Unreadable";
}

/** A 4xx answer other than 429; `status` lets callers decide what e.g. 404 means. */
export class HTTPError extends Error {
  override name = "HTTPError";
  readonly status: number;
  constructor(url: string, status: number) {
    super(`HTTP ${status}: ${url}`);
    this.status = status;
  }
}

export interface RequestOptions {
  /** Request body; makes the request a POST. */
  data?: string | Uint8Array;
  headers?: Record<string, string>;
  /** Seconds. */
  timeout?: number;
}

/** Percent-encode every character outside ASCII letters, digits and URL punctuation (non-ASCII paths). */
export function quoteUrl(url: string): string {
  let out = "";
  for (const ch of url) out += /^[A-Za-z0-9]$/.test(ch) || SAFE.has(ch) ? ch : encodeURIComponent(ch);
  return out;
}

const now = () => performance.now() / 1000;

/** Seconds to pause before retry `attempt`, raised to a numeric `Retry-After` (capped at 300). */
function pauseFor(attempt: number, retryAfter: string | null): number {
  const pause = 5 * (attempt + 1);
  return retryAfter && /^\d+$/.test(retryAfter) ? Math.max(pause, Math.min(Number(retryAfter), 300)) : pause;
}

/**
 * Body of a GET (or a POST when `data` is given) as text.
 *
 * Throws `HTTPError` for 4xx answers other than 429 and `Unreadable` when connection errors, 429 or
 * 5xx answers outlast the retries.
 *
 * @example await request("https://example.am/page", { headers: { "Accept-Language": "hy" } })
 */
export function request(url: string, options: RequestOptions = {}): Promise<string> {
  return client.request(url, options);
}

async function send(url: string, { data, headers, timeout = 60 }: RequestOptions = {}): Promise<string> {
  url = quoteUrl(url);
  const host = new URL(url).host;
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    const wait = (INTERVALS[host] ?? MIN_INTERVAL) - (now() - (last.get(host) ?? -Infinity));
    if (wait > 0) await sleep(wait * 1000);
    last.set(host, now());
    let retryAfter: string | null = null;
    try {
      const res = await fetch(url, {
        method: data === undefined ? "GET" : "POST",
        body: data,
        headers: { "User-Agent": UA, ...headers },
        signal: AbortSignal.timeout(timeout * 1000),
        redirect: "follow",
      });
      if (res.ok) return new TextDecoder("utf-8").decode(await res.arrayBuffer());
      if (res.status < 500 && res.status !== 429) throw new HTTPError(url, res.status);
      retryAfter = res.headers.get("Retry-After");
      await res.body?.cancel();
    } catch (e) {
      if (e instanceof HTTPError) throw e;
    }
    await sleep(pauseFor(attempt, retryAfter) * 1000);
  }
  throw new Unreadable(url);
}

/** The transport behind `request`; tests replace `client.request` (ES module exports can't be stubbed). */
export const client = { request: send };

/** Write `text` through a temporary file, so an interrupted run never leaves a truncated file. */
export function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
}

/** Atomically write `obj` as UTF-8 JSON with a trailing newline; `indent` as in `JSON.stringify`. */
export function writeJson(path: string, obj: unknown, indent?: number): void {
  writeText(path, JSON.stringify(obj, null, indent) + "\n");
}

/** Text stored at `path`, or `load()`'s result (saved there unless null) when absent or refreshing. */
export async function cached(path: string, load: () => Promise<string | null>, refresh = false): Promise<string | null> {
  if (existsSync(path) && !refresh) return readFileSync(path, "utf8");
  const text = await load();
  if (text !== null) writeText(path, text);
  return text;
}
