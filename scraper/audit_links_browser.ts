/**
 * Second pass of the link audit: open every link the script pass could not settle in headless Chrome.
 *
 * JavaScript-only pages, sites that refuse scripts and pages that did not seem to name what they are
 * cited for are loaded in a real browser, and the rendered page is judged with the same rules as the
 * first pass (audit_links.judgePage). A page that asks for a captcha or a login is recorded as such —
 * never solved or bypassed — and shown to readers as "not verified". Results are stored next to the
 * first-pass result in scraper/link_audit.json, then web/data/link_status.json is re-exported.
 *
 * Needs Playwright and uses the installed Google Chrome (no browser download). Playwright is not a
 * dependency of this repository; it is imported on demand, so install it without touching package.json:
 *     npm install --no-save playwright
 *     node scraper/audit_links_browser.ts [--only HOST] [--recheck] [--workers N] [--limit N]
 */
import { parseArgs } from "node:util";
import * as al from "./audit_links.ts";
import * as cu from "./check_urls.ts";
import { PY_SPACE, pyStrip, truthy } from "./textutil.ts";
import { today } from "./pycompat.ts";

/** Loose JSON, as the audit records are. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

/** The slice of Playwright's API used here; the package is loaded on demand and typed loosely. */
export interface PageLike {
  goto(url: string, options: Rec): Promise<{ status(): number } | null>;
  waitForLoadState(state: string, options: Rec): Promise<void>;
  content(): Promise<string>;
  url(): string;
  $(selector: string): Promise<unknown>;
  innerText(selector: string): Promise<string>;
  close(): Promise<void>;
}
export interface ContextLike {
  newPage(): Promise<PageLike>;
  request: { get(url: string, options: Rec): Promise<{ ok(): boolean; status(): number; headers(): Record<string, string> }> };
}

export const HOST_GAP = 1.5; // seconds between two page loads on one host
export const GOTO_TIMEOUT = 30_000; // ms
export const SETTLE_TIMEOUT = 7_000; // ms to wait for the network to go quiet after load
export const CAPTCHA_STREAK = 4; // after this many captcha pages in a row, a host is assumed to gate every page
export const CAPTCHA = /captcha|g-recaptcha|hcaptcha|cf-turnstile/iu;
export const CHALLENGE = /cf-chl|challenge-platform|\/checkpoint\//iu; // a gate in front of the page itself
export const GATE_TEXT = 1500; // a captcha widget on a page with more text than this is a form on the page, not a gate
export const LOGIN = /log in to facebook|log into facebook|log in to instagram|sign in to linkedin|join linkedin|войдите|вход в facebook/iu;
export const NO_RESULTS = new RegExp(`արդյունքների քանակը[՝:]?[${PY_SPACE}]*\\(0\\)|ոչինչ չի գտ[նվ]|no results found|nothing found|` +
  "ничего не найдено|0 results|արդյունքներ չեն գտնվել", "iu");
export const SKIP_REASONS = new Set(["dns", "noembed"]); // already conclusive: the domain is gone / the owner disabled embedding

export interface Args {
  only?: string | undefined;
  recheck: boolean;
  workers: number;
  limit?: number | undefined;
}

/** Links whose first-pass status is not ok and that a browser could still settle. */
export function candidates(cache: al.Cache, entries: al.Entries, args: Pick<Args, "only" | "recheck" | "limit">): string[] {
  const out: string[] = [];
  for (const [url, r] of cache) {
    const e = entries.get(url);
    if (!e || ![...e.kinds].some((k) => (al.LINK_KINDS as readonly string[]).includes(k))) continue;
    if (args.only && !al.urlsplit(url).netloc.includes(args.only)) continue;
    if (truthy(r["browser"]) && !args.recheck) continue;
    const { browser: _browser, ...rest } = r;
    const [status, reason] = al.statusOf(rest, url);
    if (status !== "ok" && !SKIP_REASONS.has(reason)) out.push(url);
  }
  return args.limit ? out.slice(0, args.limit) : out;
}

/** Per-host spacing, locks and captcha streaks, shared by all workers. */
export class Hosts {
  locks = new Map<string, Promise<void>>();
  last = new Map<string, number>();
  captcha = new Map<string, number>();

  /** `async with lock[host]`: run `fn` once every earlier holder of the host's lock is done. */
  async locked<T>(host: string, fn: () => Promise<T>): Promise<T> {
    const turn = (this.locks.get(host) ?? Promise.resolve()).then(fn);
    this.locks.set(host, turn.then(() => undefined, () => undefined));
    return turn;
  }

  async wait(host: string): Promise<void> {
    const gap = HOST_GAP - (performance.now() / 1000 - (this.last.get(host) ?? 0));
    if (gap > 0) await new Promise((r) => setTimeout(r, gap * 1000));
    this.last.set(host, performance.now() / 1000);
  }
}

const errorText = (e: unknown): string => `${(e as Error).name}: ${(e as Error).message}`.slice(0, 200);

/** A video file is not a page to render: ask for it and look at what comes back. */
export async function checkVideo(ctx: ContextLike, url: string): Promise<Rec> {
  try {
    const resp = await ctx.request.get(url, { timeout: GOTO_TIMEOUT, maxRedirects: 5 });
    const ok = resp.ok() && /^(?:video\/|text\/html|application\/octet-stream)/.test(resp.headers()["content-type"] ?? "");
    return { verdict: ok ? "ok" : cu.classify(resp.status(), null), status: resp.status() };
  } catch (e) {
    return { verdict: "unreachable", error: errorText(e) };
  }
}

/** Load the page, let its scripts run, and judge what a reader would see. */
export async function checkPage(ctx: ContextLike, url: string, e: al.Entry): Promise<Rec> {
  const page = await ctx.newPage();
  try {
    const resp = await page.goto(cu.encoded(url), { waitUntil: "domcontentloaded", timeout: GOTO_TIMEOUT });
    try {
      await page.waitForLoadState("networkidle", { timeout: SETTLE_TIMEOUT });
    } catch { // pages that keep polling never go idle; what has rendered is enough
    }
    const status = resp ? resp.status() : null;
    const html = await page.content();
    const res: Rec = { status, final_url: page.url(), verdict: cu.classify(status, null) };
    const text = (await page.$("body")) ? await page.innerText("body") : "";
    // An empty search result repeats the query ("nothing found for X"), so it is checked before matching.
    if (NO_RESULTS.test(text)) return { ...res, content: "noresults" };
    const judged = al.judgePage(url, e, html, page.url());
    if (judged["content"] !== "match") {
      if (CHALLENGE.test(html) || (CAPTCHA.test(html) && [...pyStrip(text)].length < GATE_TEXT)) return { ...res, verdict: "captcha" };
      if (LOGIN.test(text) || al.urlsplit(page.url()).path.includes("/login")) return { ...res, verdict: "login" };
    }
    if (res["verdict"] === "ok") Object.assign(res, judged);
    return res;
  } catch (err) { // timeouts, TLS and DNS errors all mean the reader cannot open it
    return { verdict: String((err as Error)?.message ?? err).includes("ERR_NAME_NOT_RESOLVED") ? "dns" : "unreachable", error: errorText(err) };
  } finally {
    await page.close();
  }
}

/** Pull URLs off `queue` until it is empty, storing each verdict as `cache[url].browser`. */
export async function worker(queue: string[], ctx: ContextLike, entries: al.Entries, cache: al.Cache, hosts: Hosts, progress: Map<string, number>): Promise<void> {
  for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
    const host = al.urlsplit(url).netloc;
    let res: Rec;
    if ((hosts.captcha.get(host) ?? 0) >= CAPTCHA_STREAK) {
      res = { verdict: "captcha", inferred: true };
    } else {
      const u = url;
      res = await hosts.locked(host, async () => {
        await hosts.wait(host);
        const e = entries.get(u)!;
        const isFile = (e.kinds.size === 1 && e.kinds.has("video")) || /\.(mp4|webm|mov)(\?|$)/.test(u);
        return isFile ? checkVideo(ctx, u) : checkPage(ctx, u, e);
      });
      hosts.captcha.set(host, res["verdict"] === "captcha" ? (hosts.captcha.get(host) ?? 0) + 1 : 0);
    }
    cache.get(url)!["browser"] = { ...res, checked: today() };
    const key = res["verdict"] + (truthy(res["content"]) ? "/" + res["content"] : "");
    progress.set(key, (progress.get(key) ?? 0) + 1);
    const done = (progress.get("_done") ?? 0) + 1;
    progress.set("_done", done);
    if (done % 50 === 0) {
      console.log(`  ${done} checked`);
      al.save(cache);
    }
  }
}

export async function run(args: Args): Promise<void> {
  const entries = al.collect();
  const cache = al.loadCache();
  const todo = candidates(cache, entries, args);
  const hostCounts = new Map<string, number>();
  for (const u of todo) hostCounts.set(al.urlsplit(u).netloc, (hostCounts.get(al.urlsplit(u).netloc) ?? 0) + 1);
  const top = new Map([...hostCounts].sort((a, b) => b[1] - a[1]).slice(0, 8));
  console.log(`${todo.length} links to open in the browser: ${al.pyRepr(top)}`);
  const queue = [...todo];
  const hosts = new Hosts();
  const progress = new Map<string, number>();
  const name = "playwright"; // not a dependency of the repo: `npm install --no-save playwright`
  const { chromium } = await import(name);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const ctx = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: false });
    // Images, fonts and media only slow the check down; the text decides the verdict.
    await ctx.route("**/*", (route: { request(): { resourceType(): string }; abort(): Promise<void>; continue(): Promise<void> }) =>
      ["image", "font", "media"].includes(route.request().resourceType()) ? route.abort() : route.continue());
    await Promise.all(Array.from({ length: args.workers }, () => worker(queue, ctx, entries, cache, hosts, progress)));
  } finally {
    await browser.close();
  }
  al.save(cache);
  progress.delete("_done");
  console.log("browser verdicts:", al.pyRepr(progress));
  al.exportStatus(entries, cache);
}

/** Command line; returns the exit code. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      only: { type: "string" }, recheck: { type: "boolean", default: false }, workers: { type: "string", default: "6" },
      limit: { type: "string" },
    },
  });
  await run({ only: values.only, recheck: values.recheck!, workers: Number(values.workers), limit: values.limit ? Number(values.limit) : undefined });
  return 0;
}

if (import.meta.main) process.exitCode = await main();
