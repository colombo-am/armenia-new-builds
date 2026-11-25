import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as A from "../audit_links.ts";
import * as B from "../audit_links_browser.ts";
import { clock } from "../pycompat.ts";

// Playwright is not a dependency: the browser is a small fake with the same method names.

const filler = "<p>" + "lorem ipsum dolor sit amet ".repeat(30) + "</p>";
const entry = (kinds: string[], expect: string[] = []): A.Entry => ({ kinds: new Set(kinds), projects: new Map(), expect: new Set(expect), who: new Set(), soft: false });

interface Shown {
  html?: string;
  text?: string;
  status?: number | null;
  url?: string;
  throws?: Error;
  noBody?: boolean;
  idleFails?: boolean;
}

function fakeContext(pages: Record<string, Shown>, files: Record<string, { ok: boolean; status: number; type: string } | Error> = {}) {
  const closed: string[] = [];
  const ctx: B.ContextLike = {
    async newPage() {
      let shown: Shown = {};
      let current = "";
      return {
        async goto(url: string) {
          current = url;
          shown = pages[url] ?? {};
          if (shown.throws) throw shown.throws;
          return shown.status === null ? null : { status: () => shown.status ?? 200 };
        },
        async waitForLoadState() {
          if (shown.idleFails) throw new Error("Timeout 7000ms exceeded");
        },
        content: async () => shown.html ?? "",
        url: () => shown.url ?? current,
        $: async () => (shown.noBody ? null : {}),
        innerText: async () => shown.text ?? "",
        async close() {
          closed.push(current);
        },
      };
    },
    request: {
      async get(url: string) {
        const f = files[url];
        if (f instanceof Error) throw f;
        const r = f ?? { ok: true, status: 200, type: "video/mp4" };
        return { ok: () => r.ok, status: () => r.status, headers: () => ({ "content-type": r.type }) };
      },
    },
  };
  return { ctx, closed };
}

test("candidates: unsettled links of the shown kinds, not yet opened, with conclusive reasons skipped", () => {
  const entries: A.Entries = new Map([
    ["https://a.am/1", entry(["source"])], ["https://a.am/2", entry(["website"])], ["https://b.am/3", entry(["evidence"])], ["https://a.am/4", entry(["image"])],
    ["https://a.am/5", entry(["source"])], ["https://a.am/6", entry(["social"])], ["https://a.am/7", entry(["video"])], ["https://a.am/8", entry(["source"])]]);
  const cache: A.Cache = new Map([
    ["https://a.am/1", { verdict: "ok", content: "mismatch" }], // changed: open it
    ["https://a.am/2", { verdict: "ok", content: "match" }], // ok: nothing to settle
    ["https://b.am/3", { verdict: "blocked", status: 403, browser: { verdict: "ok" } }], // already opened
    ["https://a.am/4", { verdict: "missing" }], // image-only kinds are not links
    ["https://a.am/5", { verdict: "dns" }], // conclusive
    ["https://a.am/6", { verdict: "not_embeddable" }], // conclusive
    ["https://a.am/7", { verdict: "ok", content: "js_rendered" }],
    ["https://gone.am/", { verdict: "blocked" }]]); // not shown any more
  assert.deepEqual(B.candidates(cache, entries, { recheck: false }), ["https://a.am/1", "https://a.am/7"]);
  assert.deepEqual(B.candidates(cache, entries, { recheck: true }), ["https://a.am/1", "https://b.am/3", "https://a.am/7"]);
  assert.deepEqual(B.candidates(cache, entries, { recheck: true, only: "b.am" }), ["https://b.am/3"]);
  assert.deepEqual(B.candidates(cache, entries, { recheck: true, limit: 1 }), ["https://a.am/1"]);
});

test("hosts: one load at a time per host, and a gap between two loads", async () => {
  const hosts = new B.Hosts();
  const log: string[] = [];
  const job = (name: string, ms: number) => hosts.locked("a.am", async () => {
    log.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, ms));
    log.push(`end ${name}`);
    return name;
  });
  assert.deepEqual(await Promise.all([job("x", 20), job("y", 1), hosts.locked("b.am", async () => "z")]), ["x", "y", "z"]);
  assert.deepEqual(log, ["start x", "end x", "start y", "end y"]);
  await assert.rejects(hosts.locked("a.am", async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await hosts.locked("a.am", async () => "still works"), "still works");
  hosts.last.set("c.am", performance.now() / 1000 - 10);
  const before = performance.now();
  await hosts.wait("c.am");
  assert.ok(performance.now() - before < 100, "no wait when the last load was long ago");
  assert.ok(hosts.last.get("c.am")! > performance.now() / 1000 - 1);
});

test("check_video asks for the file: video, html and octet-stream are fine", async () => {
  const { ctx } = fakeContext({}, {
    "https://v.am/a.mp4": { ok: true, status: 200, type: "video/mp4" }, "https://v.am/b": { ok: true, status: 200, type: "text/html; charset=utf-8" },
    "https://v.am/c": { ok: true, status: 200, type: "image/png" }, "https://v.am/d": { ok: false, status: 404, type: "text/html" },
    "https://v.am/e": { ok: true, status: 200, type: "application/octet-stream" }, "https://v.am/f": new Error("net::ERR_FAILED"),
  });
  assert.deepEqual(await B.checkVideo(ctx, "https://v.am/a.mp4"), { verdict: "ok", status: 200 });
  assert.equal((await B.checkVideo(ctx, "https://v.am/b"))["verdict"], "ok");
  assert.deepEqual(await B.checkVideo(ctx, "https://v.am/c"), { verdict: "ok", status: 200 });
  assert.deepEqual(await B.checkVideo(ctx, "https://v.am/d"), { verdict: "missing", status: 404 });
  assert.equal((await B.checkVideo(ctx, "https://v.am/e"))["verdict"], "ok");
  assert.deepEqual(await B.checkVideo(ctx, "https://v.am/f"), { verdict: "unreachable", error: "Error: net::ERR_FAILED" });
});

test("check_page judges the rendered page with the first pass's rules", async () => {
  const e = entry(["evidence"], ["ԵԴ/501/2023"]);
  const { ctx, closed } = fakeContext({
    "https://p.am/ok": { html: `<p>case ԵԴ/501/2023</p>${filler}`, text: "case ԵԴ/501/2023 " + "x".repeat(300), idleFails: true },
    "https://p.am/miss": { html: `<p>nothing</p>${filler}`, text: "nothing", status: 200 },
    "https://p.am/404": { html: `<p>x</p>${filler}`, status: 404 },
    "https://p.am/none": { html: "", status: null, noBody: true },
  });
  const ok = await B.checkPage(ctx, "https://p.am/ok", e);
  assert.deepEqual(ok, { status: 200, final_url: "https://p.am/ok", verdict: "ok", content: "match", matched_on: "ԵԴ/501/2023" });
  assert.deepEqual(await B.checkPage(ctx, "https://p.am/miss", e), { status: 200, final_url: "https://p.am/miss", verdict: "ok", content: "mismatch", expected: ["ԵԴ/501/2023"] });
  assert.deepEqual(await B.checkPage(ctx, "https://p.am/404", e), { status: 404, final_url: "https://p.am/404", verdict: "missing" });
  assert.deepEqual(await B.checkPage(ctx, "https://p.am/none", e), { status: null, final_url: "https://p.am/none", verdict: "unreachable" });
  assert.equal(closed.length, 4, "every page is closed");
});

test("check_page: empty search results, captcha gates, login walls and DNS errors", async () => {
  const e = entry(["evidence"], ["ԵԴ/501/2023"]);
  const { ctx, closed } = fakeContext({
    "https://p.am/s": { html: filler, text: "Արդյունքների քանակը՝ (0)" },
    "https://p.am/gate": { html: `<div class="g-recaptcha"></div>`, text: "please verify" },
    "https://p.am/form": { html: `<div class="g-recaptcha"></div>${filler}`, text: "nothing here ".repeat(200) },
    "https://p.am/cf": { html: `<script src="/cdn-cgi/challenge-platform/x"></script>${filler}`, text: "x".repeat(5000) },
    "https://p.am/in": { html: filler, text: "Log in to Facebook to continue" },
    "https://p.am/to": { html: filler, text: "x", url: "https://p.am/login?next=1" },
    "https://p.am/dns": { throws: new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at https://p.am/dns") },
    "https://p.am/slow": { throws: Object.assign(new Error("Timeout 30000ms exceeded"), { name: "TimeoutError" }) },
  });
  assert.equal((await B.checkPage(ctx, "https://p.am/s", e))["content"], "noresults");
  assert.equal((await B.checkPage(ctx, "https://p.am/gate", e))["verdict"], "captcha");
  assert.equal((await B.checkPage(ctx, "https://p.am/form", e))["verdict"], "ok", "a captcha widget on a long page is a form, not a gate");
  assert.equal((await B.checkPage(ctx, "https://p.am/cf", e))["verdict"], "captcha");
  assert.equal((await B.checkPage(ctx, "https://p.am/in", e))["verdict"], "login");
  assert.equal((await B.checkPage(ctx, "https://p.am/to", e))["verdict"], "login");
  assert.deepEqual(await B.checkPage(ctx, "https://p.am/dns", e), { verdict: "dns", error: "Error: page.goto: net::ERR_NAME_NOT_RESOLVED at https://p.am/dns" });
  assert.deepEqual(await B.checkPage(ctx, "https://p.am/slow", e), { verdict: "unreachable", error: "TimeoutError: Timeout 30000ms exceeded" });
  assert.equal(closed.length, 8);
});

test("worker stores each verdict next to the first pass's, infers a gated host and counts verdicts", async (t) => {
  const now = clock.now;
  clock.now = () => new Date(2026, 10, 8);
  t.after(() => { clock.now = now; });
  const log = t.mock.method(console, "log", () => undefined);
  const urls = ["https://g.am/1", "https://g.am/2", "https://g.am/3", "https://g.am/4", "https://g.am/5", "https://g.am/6", "https://h.am/clip.mp4", "https://i.am/ok"];
  const gate: Shown = { html: `<div class="g-recaptcha"></div>`, text: "verify" };
  const { ctx } = fakeContext({
    "https://g.am/1": gate, "https://g.am/2": gate, "https://g.am/3": gate, "https://g.am/4": gate, "https://g.am/5": gate, "https://g.am/6": gate,
    "https://i.am/ok": { html: `<p>x</p>${filler}`, text: "y" },
  });
  const entries: A.Entries = new Map(urls.map((u) => [u, entry(u.endsWith(".mp4") ? ["video"] : ["evidence"], ["zzzzzz"])]));
  const cache: A.Cache = new Map(urls.map((u) => [u, { verdict: "ok" }]));
  const hosts = new B.Hosts();
  hosts.last.set("g.am", performance.now() / 1000 - 10);
  const progress = new Map<string, number>();
  const queue = [...urls];
  // both hosts are paced by the gap, so shrink it for the test through the clock of `last`
  const spacing = (h: string) => hosts.last.set(h, -1e9);
  for (const h of ["g.am", "h.am", "i.am"]) spacing(h);
  const origWait = hosts.wait.bind(hosts);
  hosts.wait = async (h) => { spacing(h); await origWait(h); };
  await B.worker(queue, ctx, entries, cache, hosts, progress);
  assert.deepEqual(queue, []);
  assert.deepEqual(cache.get("https://g.am/1")!["browser"], { status: 200, final_url: "https://g.am/1", verdict: "captcha", checked: "2026-11-08" });
  assert.deepEqual(cache.get("https://g.am/5")!["browser"], { verdict: "captcha", inferred: true, checked: "2026-11-08" }, "after four captchas in a row the rest of the host is assumed gated");
  assert.deepEqual(cache.get("https://h.am/clip.mp4")!["browser"], { verdict: "ok", status: 200, checked: "2026-11-08" });
  assert.equal(cache.get("https://i.am/ok")!["browser"]["content"], "mismatch");
  assert.deepEqual(Object.fromEntries(progress), { captcha: 6, ok: 1, "ok/mismatch": 1, _done: 8 });
  assert.equal(log.mock.callCount(), 0, "progress is printed every 50 links only");
});

test("run needs Playwright, which is not a dependency of the repo", async (t) => {
  let installed = true;
  try {
    import.meta.resolve("playwright");
  } catch {
    installed = false;
  }
  if (installed) return t.skip("playwright is installed: not launching a real browser from a test");
  const dir = mkdtempSync(join(tmpdir(), "audit-browser-"));
  const saved = { ...A.paths };
  A.paths.projects = join(dir, "projects.json");
  A.paths.connections = join(dir, "none.json");
  A.paths.cache = join(dir, "cache.json");
  t.after(() => Object.assign(A.paths, saved));
  t.mock.method(console, "log", () => undefined);
  writeFileSync(A.paths.projects, JSON.stringify({ projects: [] }));
  await assert.rejects(B.run({ recheck: false, workers: 1 }), /playwright/i);
});
