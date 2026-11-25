import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import * as E from "../extra_sources.ts";
import { HTTPError, INTERVALS, Unreadable, client } from "../fetch.ts";
import { pyDumps } from "../pycompat.ts";

type Case = { ok: unknown } | { error: string };
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const tmp = (): string => mkdtempSync(join(tmpdir(), "xs-"));
const intFloats = (t: string): string => t.replace(/^(\s*(?:"(?:[^"\\]|\\.)*": )?-?\d+)\.0(,?)$/gm, "$1$2");

/** `fn()` must give the Python result: the same value, or an exception when Python raised one. */
async function same(label: string, expected: Case, fn: () => unknown): Promise<void> {
  if ("error" in expected) await assert.rejects(async () => fn(), () => true, label);
  else assert.deepEqual(plain(await fn()), expected.ok, label);
}

/** Serve `pages` (full URL -> body) through `client.request`; any other URL answers 404. A fresh cache each time. */
function site(pages: Record<string, string>): void {
  E.PATHS.cache = tmp();
  mock.method(client, "request", async (url: string) => {
    const body = pages[url];
    if (body === undefined) throw new HTTPError(url, 404);
    return body;
  });
}
const allPages = (): Record<string, string> => Object.assign({}, ...Object.values<Record<string, string>>(GOLDEN.pages));

test.beforeEach(() => mock.method(console, "error", () => {}));
test.afterEach(() => mock.restoreAll());

test("stripTags matches Python (script/svg blocks, \\b before the tag end, entities, blank lines)", async () => {
  for (const c of GOLDEN.strip_tags) await same(JSON.stringify(c.v), c.out, () => E.stripTags(c.v));
});

test("unescape matches html.unescape, including dropped control references; fuzzed stripTags and short", async () => {
  for (const c of GOLDEN.unescape) assert.equal(E.unescape(c.s), c.out, JSON.stringify(c.s));
  for (const c of GOLDEN.fuzz_strip_tags) await same(JSON.stringify(c.v), c.out, () => E.stripTags(c.v));
  for (const c of GOLDEN.fuzz_short) await same(`${JSON.stringify(c.v)}/${c.n}`, c.out, () => E.short(c.v, c.n));
});

test("short decodes entities, collapses space and cuts at a word boundary in code points", async () => {
  for (const c of GOLDEN.short) await same(`${String(c.v).slice(0, 20)}/${c.n}`, c.out, () => E.short(c.v, c.n));
});

test("toNum, pyFloat and pyInt reproduce float()/int() parsing, Unicode digits and underscores included", async () => {
  for (const c of GOLDEN.to_num) await same(JSON.stringify(c.v), c.out, () => E.toNum(c.v));
  for (const c of GOLDEN.py_float) {
    const got = E.pyFloat(c.v);
    if ("error" in c.out) assert.equal(got, null, JSON.stringify(c.v));
    else if (typeof c.out.ok === "string") assert.equal(String(got), c.out.ok === "nan" ? "NaN" : c.out.ok === "inf" ? "Infinity" : "-Infinity");
    else assert.equal(got, c.out.ok, JSON.stringify(c.v));
  }
  for (const c of GOLDEN.py_int) assert.equal(E.pyInt(c.v), "error" in c.out ? null : c.out.ok, JSON.stringify(c.v));
});

test("validCoords, setCoords and setPrice follow the Armenia box, 7-digit rounding and currency names", async () => {
  for (const c of GOLDEN.valid_coords) await same(`${c.lat},${c.lng}`, c.out, () => E.validCoords(c.lat, c.lng));
  for (const c of GOLDEN.set_coords) {
    await same(`${c.lat},${c.lng}`, c.out, () => {
      const r = E.blank("t", "u");
      E.setCoords(r, c.lat, c.lng);
      return [r.lat, r.lng];
    });
  }
  for (const c of GOLDEN.set_price) {
    await same(`${c.v} ${c.cur}`, c.out, () => {
      const r = E.blank("t", "u");
      E.setPrice(r, c.v, c.cur, c.raw);
      return [r.price_min_usd_m2, r.price_min_amd_m2, r.price_currency_raw];
    });
  }
});

test("ldJsonBlocks, geolnTextField, camTable and jsonObjectsAfter match Python", async () => {
  for (const c of GOLDEN.ld_json_blocks) await same(c.page.slice(0, 50), c.out, () => E.ldJsonBlocks(c.page));
  for (const c of GOLDEN.geoln_text_field) await same(JSON.stringify(c.text), c.out, () => E.geolnTextField(c.text, c.label));
  for (const c of GOLDEN.cam_table) await same(c.page.slice(0, 50), c.out, () => Object.fromEntries(E.camTable(c.page)));
  for (const c of GOLDEN.json_objects_after) await same(c.page.slice(0, 50), c.out, () => E.jsonObjectsAfter(c.page, c.marker));
  for (const c of GOLDEN.etagi_deadline) await same(JSON.stringify(c.v), c.out, () => E.etagiDeadline(c.v));
});

test("normTitle, distanceM, richness, sameProject and dedupe match Python", async () => {
  for (const c of GOLDEN.norm_title) await same(c.v, c.out, () => E.normTitle(c.v));
  for (const c of GOLDEN.distance_m) assert.ok(Math.abs(E.distanceM(c.a, c.b) - c.out.ok) < 1e-6, JSON.stringify(c));
  for (const c of GOLDEN.richness) await same("richness", c.out, () => E.richness(c.r));
  for (const c of GOLDEN.same_project) await same(`${c.a.title}|${c.b.title}`, c.out, () => E.sameProject(c.a, c.b));
  for (const c of GOLDEN.dedupe) await same(String(c.recs.length), c.out, () => E.dedupe(structuredClone(c.recs)));
});

test("urljoin and urlparse match urllib.parse (case, spaces and non-ASCII left alone)", async () => {
  for (const c of GOLDEN.urljoin) await same(`${c.base} + ${c.url}`, c.out, () => E.urljoin(c.base, c.url));
  for (const c of GOLDEN.urlparse) {
    await same(c.url, c.out, () => {
      const p = E.urlparse(c.url);
      return [p.scheme, p.netloc, p.path, p.params, p.query, p.fragment];
    });
  }
});

test("geoln: listing crawl, project pages (JSON-LD Event/FAQ, text fields, gallery window)", async () => {
  site(allPages());
  assert.deepEqual(plain(await E.geolnProjectUrls()), GOLDEN.geoln_urls.ok);
  for (const [u, out] of Object.entries<Case>(GOLDEN.geoln_project)) await same(u, out, () => E.geolnProject(u));
  await same("scrape", GOLDEN.scrape_geoln, () => E.scrapeGeoln());
});

test("construction.am: details table, developer, price, images and videos", async () => {
  site(allPages());
  for (const [u, out] of Object.entries<Case>(GOLDEN.cam_project)) await same(u, out, () => E.camProject(u));
  await same("scrape", GOLDEN.scrape_cam, () => E.scrapeConstructionAm());
});

test("etagi: embedded JSON objects, coordinates, photos", async () => {
  site(allPages());
  for (const [id, c] of Object.entries<{ item: unknown; out: Case }>(GOLDEN.etagi_project)) await same(id, c.out, () => E.etagiProject(c.item));
  await same("scrape", GOLDEN.scrape_etagi, () => E.scrapeEtagi());
});

test("dignisi: JSON-LD, header, status, price, stats and images; sitemap index; non-Armenian pages dropped", async () => {
  site(allPages());
  for (const [u, out] of Object.entries<Case>(GOLDEN.dignisi_project)) await same(u, out, () => E.dignisiProject(u));
  await same("scrape", GOLDEN.scrape_dignisi, () => E.scrapeDignisi());
});

test("ac-box: Alpine JSON.parse payloads, building records, catalogue merge", async () => {
  site(allPages());
  for (const [u, out] of Object.entries<Case>(GOLDEN.acbox_args)) await same(u, out, () => E.acboxJsonParseArgs(allPages()[u]!));
  for (const c of GOLDEN.acbox_record) await same(String(c.b.slug), c.out, () => E.acboxRecord(c.b));
  await same("scrape", GOLDEN.scrape_acbox, () => E.scrapeAcbox());
});

test("newcity.am: address, name and completion from the meta description", async () => {
  site(allPages());
  await same("scrape", GOLDEN.scrape_newcity, () => E.scrapeNewcity());
});

test("main: same bytes as Python for a full run, a partial run (carry-forward, unknown key) and a fresh output", async () => {
  const dir = tmp();
  E.PATHS.out = join(dir, "extra_sources.json");
  const seed = (): void => writeFileSync(E.PATHS.out, JSON.stringify(GOLDEN.main_previous, null, 1));
  const boom = async (): Promise<never> => { throw new Error("blocked"); };
  const saved = E.SCRAPERS.geoln!;

  seed();
  const noCam = allPages();
  for (const u of Object.keys(GOLDEN.pages.cam)) delete noCam[u];
  site(noCam);
  E.SCRAPERS.geoln = boom;
  try {
    await E.main([]);
    assert.equal(readFileSync(E.PATHS.out, "utf8"), intFloats(GOLDEN.main_all), "all sources: geoln fails, construction.am is empty and carried forward");

    seed();
    site(allPages());
    await E.main(["newcity.am", "dignisi", "unknown-key"]);
    assert.equal(readFileSync(E.PATHS.out, "utf8"), intFloats(GOLDEN.main_some), "selected sources only");

    writeFileSync(E.PATHS.out, "[]");
    mock.restoreAll();
    mock.method(console, "error", () => {});
    site(allPages());
    E.SCRAPERS.geoln = saved;
    const { unlinkSync } = await import("node:fs");
    unlinkSync(E.PATHS.out);
    await E.main(["ac-box", "construction.am"]);
    assert.equal(readFileSync(E.PATHS.out, "utf8"), intFloats(GOLDEN.main_fresh), "no previous output");
  } finally {
    E.SCRAPERS.geoln = saved;
  }
});

test("fetch keeps the cache layout and policy of the Python crawler", async () => {
  for (const c of GOLDEN.fetch) {
    E.PATHS.cache = tmp();
    const seen: { headers: Record<string, string>; timeout: number }[] = [];
    mock.method(client, "request", async (_url: string, o: { headers: Record<string, string>; timeout: number }) => {
      seen.push(o);
      if (c.body === null) throw new Unreadable(c.url);
      return c.body;
    });
    assert.equal(await E.fetch(c.url), c.first ?? "");
    assert.equal(await E.fetch(c.url), c.second ?? "");
    const files = existsSync(E.PATHS.cache) ? Object.fromEntries(readdirSync(E.PATHS.cache).map((n) => [n, readFileSync(join(E.PATHS.cache, n), "utf8")])) : {};
    assert.deepEqual(files, c.files, c.url);
    if (c.body !== null) {
      assert.equal(seen.length, c.ncalls, c.url);
      assert.deepEqual([seen[0]!.headers["User-Agent"], seen[0]!.headers["Accept-Language"], seen[0]!.timeout], c.headers.slice(0, 3).map((x: unknown, i: number) => (i === 2 ? 40 : x)), c.url);
    }
    mock.restoreAll();
    mock.method(console, "error", () => {});
  }
});

test("the crawler waits DELAY between requests to each source host", () => {
  assert.equal(E.DELAY, 0.6);
  for (const host of ["geoln.com", "www.construction.am", "yerevan.etagi.com", "dignisi.am", "ac-box.com", "newcity.am"]) assert.equal(INTERVALS[host], 0.6);
});

test("committed scraper/extra_sources.json round-trips through the TS writer", { skip: !existsSync(join(import.meta.dirname, "..", "extra_sources.json")) }, () => {
  const text = readFileSync(join(import.meta.dirname, "..", "extra_sources.json"), "utf8");
  assert.equal(pyDumps(JSON.parse(text), { ensureAscii: false, indent: 1 }), intFloats(text));
});

/** Expected values below were produced by running the Python implementation (scraper/*.py) on the same inputs. */
// eslint-disable-next-line
const GOLDEN: Record<string, any> = {
  "strip_tags": [
    {"v": "<p>Hello <b>world</b></p><p>Second</p>", "out": {"ok": "Hello world \n Second"}},
    {"v": "<div>A</div>\n\n\n<div>B</div><br/>C<br>D<BR />E", "out": {"ok": "A\n B\nC\nD E"}},
    {"v": "x<script>var a='<b>';</script>y<style>p{}</style>z<svg><path d='M0'/></svg>w", "out": {"ok": "x y z w"}},
    {"v": "<svgé>keep</svgé> <scriptx>keep</scriptx> <scripty>kept</scripty>", "out": {"ok": "keep keep kept"}},
    {"v": "<SCRIPT>drop</SCRIPT>after <script >drop2</script>", "out": {"ok": "drop after"}},
    {"v": "<h3>Title</h3><H3>Upper</H3><h٣>arabic</h٣></h3>", "out": {"ok": "Title\n Upper arabic"}},
    {"v": "&amp; &lt;b&gt; &mdash; &#8212; &#x27; &nbsp;x &copy &ampfoo &#128512; &bogus; &#0; &#x80; &#xD800; &#1114112; &eacute &Eacute;", "out": {"ok": "& <b> — — '  x © &foo 😀 &bogus; � € � � é É"}},
    {"v": "<li>Ա</li><li>Բ</li>Բարև   աշխարհ\t\tՅ  \r\n  Здравствуй,   мир", "out": {"ok": "Ա\n Բ\nԲարև աշխարհ Յ \n Здравствуй, мир"}},
    {"v": "a b c﻿de\u001ff", "out": {"ok": "a b c﻿de\u001ff"}},
    {"v": "  \n\n  <p> </p>  \n x \n\n\n y", "out": {"ok": "x \n y"}},
    {"v": "<a href='x'>link</a> <img src=x> <!-- c --> text", "out": {"ok": "link text"}},
    {"v": "", "out": {"ok": ""}},
    {"v": null, "out": {"ok": ""}},
    {"v": "<>", "out": {"ok": "<>"}},
    {"v": "<<b>>", "out": {"ok": ">"}},
    {"v": "1 < 2 > 0", "out": {"ok": "1 0"}},
  ],
  "short": [
    {"v": "", "n": 600, "out": {"ok": ""}},
    {"v": null, "n": 600, "out": {"ok": ""}},
    {"v": "a b c", "n": 600, "out": {"ok": "a b c"}},
    {"v": "  spaced \n  out text  ", "n": 600, "out": {"ok": "spaced out text"}},
    {"v": "слово0 слово1 слово2 слово3 слово4 слово5 слово6 слово7 слово8 слово9 слово10 слово11 слово12 слово13 слово14 слово15 слово16 слово17 слово18 слово19 слово20 слово21 слово22 слово23 слово24 слово25 слово26 слово27 слово28 слово29 слово30 слово31 слово32 слово33 слово34 слово35 слово36 слово37 слово38 слово39 слово40 слово41 слово42 слово43 слово44 слово45 слово46 слово47 слово48 слово49 слово50 слово51 слово52 слово53 слово54 слово55 слово56 слово57 слово58 слово59 слово60 слово61 слово62 слово63 слово64 слово65 слово66 слово67 слово68 слово69 слово70 слово71 слово72 слово73 слово74 слово75 слово76 слово77 слово78 слово79 слово80 слово81 слово82 слово83 слово84 слово85 слово86 слово87 слово88 слово89 слово90 слово91 слово92 слово93 слово94 слово95 слово96 слово97 слово98 слово99 слово100 слово101 слово102 слово103 слово104 слово105 слово106 слово107 слово108 слово109 слово110 слово111 слово112 слово113 слово114 слово115 слово116 слово117 слово118 слово119 слово120 слово121 слово122 слово123 слово124 слово125 слово126 слово127 слово128 слово129 слово130 слово131 слово132 слово133 слово134 слово135 слово136 слово137 слово138 слово139 слово140 слово141 слово142 слово143 слово144 слово145 слово146 слово147 слово148 слово149 слово150 слово151 слово152 слово153 слово154 слово155 слово156 слово157 слово158 слово159 слово160 слово161 слово162 слово163 слово164 слово165 слово166 слово167 слово168 слово169 слово170 слово171 слово172 слово173 слово174 слово175 слово176 слово177 слово178 слово179 слово180 слово181 слово182 слово183 слово184 слово185 слово186 слово187 слово188 слово189 слово190 слово191 слово192 слово193 слово194 слово195 слово196 слово197 слово198 слово199", "n": 600, "out": {"ok": "слово0 слово1 слово2 слово3 слово4 слово5 слово6 слово7 слово8 слово9 слово10 слово11 слово12 слово13 слово14 слово15 слово16 слово17 слово18 слово19 слово20 слово21 слово22 слово23 слово24 слово25 слово26 слово27 слово28 слово29 слово30 слово31 слово32 слово33 слово34 слово35 слово36 слово37 слово38 слово39 слово40 слово41 слово42 слово43 слово44 слово45 слово46 слово47 слово48 слово49 слово50 слово51 слово52 слово53 слово54 слово55 слово56 слово57 слово58 слово59 слово60 слово61 слово62 слово63 слово64 слово65 слово66 слово67 слово68 слово69 слово70 слово71 слово72 слово73 слово74 слово75…"}},
    {"v": "слово0 слово1 слово2 слово3 слово4 слово5 слово6 слово7 слово8 слово9 слово10 слово11 слово12 слово13 слово14 слово15 слово16 слово17 слово18 слово19 слово20 слово21 слово22 слово23 слово24 слово25 слово26 слово27 слово28 слово29 слово30 слово31 слово32 слово33 слово34 слово35 слово36 слово37 слово38 слово39 слово40 слово41 слово42 слово43 слово44 слово45 слово46 слово47 слово48 слово49 слово50 слово51 слово52 слово53 слово54 слово55 слово56 слово57 слово58 слово59 слово60 слово61 слово62 слово63 слово64 слово65 слово66 слово67 слово68 слово69 слово70 слово71 слово72 слово73 слово74 слово75 слово76 слово77 слово78 слово79 слово80 слово81 слово82 слово83 слово84 слово85 слово86 слово87 слово88 слово89 слово90 слово91 слово92 слово93 слово94 слово95 слово96 слово97 слово98 слово99 слово100 слово101 слово102 слово103 слово104 слово105 слово106 слово107 слово108 слово109 слово110 слово111 слово112 слово113 слово114 слово115 слово116 слово117 слово118 слово119 слово120 слово121 слово122 слово123 слово124 слово125 слово126 слово127 слово128 слово129 слово130 слово131 слово132 слово133 слово134 слово135 слово136 слово137 слово138 слово139 слово140 слово141 слово142 слово143 слово144 слово145 слово146 слово147 слово148 слово149 слово150 слово151 слово152 слово153 слово154 слово155 слово156 слово157 слово158 слово159 слово160 слово161 слово162 слово163 слово164 слово165 слово166 слово167 слово168 слово169 слово170 слово171 слово172 слово173 слово174 слово175 слово176 слово177 слово178 слово179 слово180 слово181 слово182 слово183 слово184 слово185 слово186 слово187 слово188 слово189 слово190 слово191 слово192 слово193 слово194 слово195 слово196 слово197 слово198 слово199", "n": 50, "out": {"ok": "слово0 слово1 слово2 слово3 слово4 слово5 слово6…"}},
    {"v": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "n": 600, "out": {"ok": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…"}},
    {"v": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx y", "n": 600, "out": {"ok": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…"}},
    {"v": "Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր ", "n": 600, "out": {"ok": "Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր Armenian Արաբկիր…"}},
    {"v": "😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji ", "n": 600, "out": {"ok": "😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀 emoji 😀…"}},
    {"v": "&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;&mdash; &amp;", "n": 600, "out": {"ok": "— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &— &"}},
    {"v": "a b", "n": 3, "out": {"ok": "a b"}},
    {"v": "a b", "n": 2, "out": {"ok": "a…"}},
    {"v": "ab cd ef", "n": 5, "out": {"ok": "ab…"}},
    {"v": "word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word ", "n": 600, "out": {"ok": "word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word…"}},
    {"v": "ab cd ef", "n": 5, "out": {"ok": "ab…"}},
  ],
  "to_num": [
    {"v": "1 185", "out": {"ok": 1185.0}},
    {"v": "400,000", "out": {"ok": 400000.0}},
    {"v": "1500.5", "out": {"ok": 1500.5}},
    {"v": "abc", "out": {"ok": null}},
    {"v": "", "out": {"ok": null}},
    {"v": null, "out": {"ok": null}},
    {"v": "1.2.3", "out": {"ok": null}},
    {"v": ".", "out": {"ok": null}},
    {"v": 1500, "out": {"ok": 1500.0}},
    {"v": 1500.5, "out": {"ok": 1500.5}},
    {"v": 0, "out": {"ok": 0.0}},
    {"v": "٣٤٥", "out": {"ok": 345.0}},
    {"v": "$1,200/m²", "out": {"ok": 1200.0}},
    {"v": true, "out": {"ok": null}},
    {"v": "1e5", "out": {"ok": 15.0}},
    {"v": "0", "out": {"ok": 0.0}},
    {"v": "0.0", "out": {"ok": 0.0}},
    {"v": "12 000", "out": {"ok": 12000.0}},
    {"v": "1,2,3.5", "out": {"ok": 123.5}},
    {"v": "5.", "out": {"ok": 5.0}},
    {"v": ".5", "out": {"ok": 0.5}},
    {"v": -3, "out": {"ok": 3.0}},
    {"v": "–7", "out": {"ok": 7.0}},
  ],
  "py_float": [
    {"v": "40.1", "out": {"ok": 40.1}},
    {"v": " 40.1 ", "out": {"ok": 40.1}},
    {"v": "4_0.1", "out": {"ok": 40.1}},
    {"v": "1__0", "out": {"error": "ValueError"}},
    {"v": "_1", "out": {"error": "ValueError"}},
    {"v": "1_", "out": {"error": "ValueError"}},
    {"v": "inf", "out": {"ok": "inf"}},
    {"v": "-Infinity", "out": {"ok": "-inf"}},
    {"v": "nan", "out": {"ok": "nan"}},
    {"v": "1e3", "out": {"ok": 1000.0}},
    {"v": "1E-2", "out": {"ok": 0.01}},
    {"v": ".5", "out": {"ok": 0.5}},
    {"v": "5.", "out": {"ok": 5.0}},
    {"v": "+.5", "out": {"ok": 0.5}},
    {"v": "", "out": {"error": "ValueError"}},
    {"v": "abc", "out": {"error": "ValueError"}},
    {"v": "١٢٫٥", "out": {"error": "ValueError"}},
    {"v": "١٢.٥", "out": {"ok": 12.5}},
    {"v": "1,5", "out": {"error": "ValueError"}},
    {"v": "0x10", "out": {"error": "ValueError"}},
    {"v": "1 000", "out": {"error": "ValueError"}},
    {"v": " 7 ", "out": {"ok": 7.0}},
    {"v": 7, "out": {"ok": 7.0}},
    {"v": 7.5, "out": {"ok": 7.5}},
    {"v": true, "out": {"ok": 1.0}},
    {"v": null, "out": {"error": "TypeError"}},
    {"v": [1], "out": {"error": "TypeError"}},
    {"v": {}, "out": {"error": "TypeError"}},
  ],
  "py_int": [
    {"v": "12", "out": {"ok": 12}},
    {"v": " 12 ", "out": {"ok": 12}},
    {"v": "1_2", "out": {"ok": 12}},
    {"v": "1__2", "out": {"error": "ValueError"}},
    {"v": "+5", "out": {"ok": 5}},
    {"v": "-5", "out": {"ok": -5}},
    {"v": "٣٤", "out": {"ok": 34}},
    {"v": "1.5", "out": {"error": "ValueError"}},
    {"v": "", "out": {"error": "ValueError"}},
    {"v": "abc", "out": {"error": "ValueError"}},
    {"v": 12, "out": {"ok": 12}},
    {"v": 12.9, "out": {"ok": 12}},
    {"v": -12.9, "out": {"ok": -12}},
    {"v": 1e+30, "out": {"ok": 1000000000000000019884624838656}},
    {"v": true, "out": {"ok": 1}},
    {"v": null, "out": {"error": "TypeError"}},
    {"v": "inf", "out": {"error": "ValueError"}},
  ],
  "valid_coords": [
    {"lat": 40.2, "lng": 44.5, "out": {"ok": true}},
    {"lat": "40.2", "lng": "44.5", "out": {"ok": true}},
    {"lat": 38.8, "lng": 43.4, "out": {"ok": true}},
    {"lat": 41.35, "lng": 46.7, "out": {"ok": true}},
    {"lat": 41.36, "lng": 44, "out": {"ok": false}},
    {"lat": 38.79, "lng": 44, "out": {"ok": false}},
    {"lat": 40, "lng": 43.39, "out": {"ok": false}},
    {"lat": null, "lng": 44, "out": {"ok": false}},
    {"lat": 40, "lng": null, "out": {"ok": false}},
    {"lat": "abc", "lng": 44, "out": {"ok": false}},
    {"lat": "", "lng": "", "out": {"ok": false}},
    {"lat": "inf", "lng": 44, "out": {"ok": false}},
    {"lat": "nan", "lng": 44, "out": {"ok": false}},
    {"lat": true, "lng": 44, "out": {"ok": false}},
    {"lat": "40,2", "lng": "44", "out": {"ok": false}},
  ],
  "set_coords": [
    {"lat": 40.2, "lng": 44.5, "out": {"ok": [40.2, 44.5]}},
    {"lat": "40.2", "lng": "44.5", "out": {"ok": [40.2, 44.5]}},
    {"lat": 38.8, "lng": 43.4, "out": {"ok": [38.8, 43.4]}},
    {"lat": 41.35, "lng": 46.7, "out": {"ok": [41.35, 46.7]}},
    {"lat": 41.36, "lng": 44, "out": {"ok": [null, null]}},
    {"lat": 38.79, "lng": 44, "out": {"ok": [null, null]}},
    {"lat": 40, "lng": 43.39, "out": {"ok": [null, null]}},
    {"lat": null, "lng": 44, "out": {"ok": [null, null]}},
    {"lat": 40, "lng": null, "out": {"ok": [null, null]}},
    {"lat": "abc", "lng": 44, "out": {"ok": [null, null]}},
    {"lat": "", "lng": "", "out": {"ok": [null, null]}},
    {"lat": "inf", "lng": 44, "out": {"ok": [null, null]}},
    {"lat": "nan", "lng": 44, "out": {"ok": [null, null]}},
    {"lat": true, "lng": 44, "out": {"ok": [null, null]}},
    {"lat": "40,2", "lng": "44", "out": {"ok": [null, null]}},
    {"lat": 40.123456789, "lng": 44.987654321, "out": {"ok": [40.1234568, 44.9876543]}},
    {"lat": 40.00000005, "lng": 44.00000015, "out": {"ok": [40.0, 44.0000001]}},
    {"lat": 40.12345675, "lng": 44.5, "out": {"ok": [40.1234568, 44.5]}},
    {"lat": "40.1234565", "lng": "44.5", "out": {"ok": [40.1234565, 44.5]}},
  ],
  "set_price": [
    {"v": "1 185", "cur": "USD", "raw": " from 1 185 $ ", "out": {"ok": [1185.0, null, "from 1 185 $"]}},
    {"v": "1,200", "cur": "$", "raw": "x", "out": {"ok": [1200.0, null, "x"]}},
    {"v": "450000", "cur": "AMD", "raw": "y", "out": {"ok": [null, 450000.0, "y"]}},
    {"v": "450000", "cur": "֏", "raw": "z", "out": {"ok": [null, 450000.0, "z"]}},
    {"v": "90000", "cur": "dram", "raw": "w", "out": {"ok": [null, 90000.0, "w"]}},
    {"v": "90000", "cur": "Dram", "raw": "w", "out": {"ok": [null, 90000.0, "w"]}},
    {"v": "5", "cur": "EUR", "raw": "e", "out": {"ok": [null, null, "e"]}},
    {"v": "5", "cur": "", "raw": "e", "out": {"ok": [null, null, "e"]}},
    {"v": null, "cur": "USD", "raw": "n", "out": {"ok": [null, null, ""]}},
    {"v": 0, "cur": "USD", "raw": "zero", "out": {"ok": [null, null, ""]}},
    {"v": "0", "cur": "USD", "raw": "zero", "out": {"ok": [null, null, ""]}},
    {"v": "abc", "cur": "USD", "raw": "bad", "out": {"ok": [null, null, ""]}},
    {"v": 1450, "cur": "usd", "raw": "from $1450/m²", "out": {"ok": [1450.0, null, "from $1450/m²"]}},
    {"v": 1450.5, "cur": "USD", "raw": "r", "out": {"ok": [1450.5, null, "r"]}},
    {"v": "٣٤٥", "cur": "USD", "raw": "arabic", "out": {"ok": [345.0, null, "arabic"]}},
    {"v": "1.2.3", "cur": "USD", "raw": "bad", "out": {"ok": [null, null, ""]}},
  ],
  "ld_json_blocks": [
    {"page": "<script type=\"application/ld+json\">{\"@type\":\"Event\",\"name\":\"A\"}</script>", "out": {"ok": [{"@type": "Event", "name": "A"}]}},
    {"page": "<script type=\"application/ld+json\">[{\"@type\":\"A\"},\"str\",{\"@type\":\"B\"}]</script><script type=\"application/ld+json\" id=\"x\">{\"@graph\":[{\"@type\":\"G1\"},{\"@type\":\"G2\"},5]}</script>", "out": {"ok": [{"@type": "A"}, {"@type": "B"}, {"@type": "G1"}, {"@type": "G2"}]}},
    {"page": "<script type=\"application/ld+json\">{bad</script><script type=\"application/ld+json\">{\"@type\":\"Ok\"}</script>", "out": {"ok": [{"@type": "Ok"}]}},
    {"page": "<script type=\"application/ld+json\">\n{\n\"@type\": \"Multi\",\n\"n\": \"Ժ\"\n}\n</script>", "out": {"ok": [{"@type": "Multi", "n": "Ժ"}]}},
    {"page": "<script type=\"application/ld+json\">{\"@graph\":{\"@type\":\"NotList\"}}</script><script type=\"application/ld+json\">[]</script>", "out": {"ok": []}},
    {"page": "<script type=\"text/javascript\">{\"@type\":\"No\"}</script>", "out": {"ok": []}},
    {"page": "", "out": {"ok": []}},
  ],
  "geoln_text_field": [
    {"text": "Окончание постройки\n4 квартал\n2099", "label": "Окончание постройки", "out": {"ok": "4 квартал 2099"}},
    {"text": "Окончание постройки\n2099\nЭтажей\n9", "label": "Окончание постройки", "out": {"ok": "2099"}},
    {"text": "Окончание постройки  \n  III кв.\n  2027 \nx", "label": "Окончание постройки", "out": {"ok": "III кв. 2027"}},
    {"text": "Окончание постройки\n\n\n2030", "label": "Окончание постройки", "out": {"ok": "2030"}},
    {"text": "Окончание постройки", "label": "Окончание постройки", "out": {"ok": ""}},
    {"text": "Этажей\n9", "label": "Этажей", "out": {"ok": "9"}},
    {"text": "Этажей\n9\n2025", "label": "Этажей", "out": {"ok": "9 2025"}},
    {"text": "none", "label": "Этажей", "out": {"ok": ""}},
    {"text": "Label (x)\nvalue", "label": "Label (x)", "out": {"ok": "value"}},
    {"text": "Label \n value ", "label": "Label", "out": {"ok": "value"}},
    {"text": "Этажей\n١٢٣٤", "label": "Этажей", "out": {"ok": "١٢٣٤"}},
    {"text": "Этажей\nx\n١٢٣٤", "label": "Этажей", "out": {"ok": "x ١٢٣٤"}},
  ],
  "cam_table": [
    {"page": "<table><tr><td>1</td><td>Developer</td><td>Acme &amp; Co</td></tr><tr><td></td><td>Floors Above Ground</td><td> 12\n floors </td></tr></table>", "out": {"ok": {"Developer": "Acme & Co", "Floors Above Ground": "12 floors"}}},
    {"page": "<table><tr><td>a</td><td></td><td>skipped empty label</td></tr><tr><td>x</td><td>Dup</td><td>1</td></tr><tr><td>x</td><td>Dup</td><td>2</td></tr><tr><td>only two</td><td>cells</td></tr></table>", "out": {"ok": {"Dup": "2"}}},
    {"page": "<tr><td class='a'>i</td><td><b>Completion</b></td><td>2027 / Completed</td></tr>", "out": {"ok": {"Completion": "2027 / Completed"}}},
    {"page": "<tr>\n<td>1</td>\n<td>L</td>\n<td>V</td></tr>", "out": {"ok": {"L": "V"}}},
    {"page": "no table", "out": {"ok": {}}},
  ],
  "json_objects_after": [
    {"page": "x\"newHouseGps\":[{\"la\":40.2,\"lo\":44.5}] y\"newHouseGps\":[{\"la\":1}]", "marker": "\"newHouseGps\":[", "out": {"ok": [[{"la": 40.2, "lo": 44.5}], [{"la": 1}]]}},
    {"page": "\"newHouse\":{\"a\":{\"b\":[1,2]},\"d\":\"}\"} \"newHouse\":{bad \"newHouse\":{\"ok\":1}", "marker": "\"newHouse\":{", "out": {"ok": [{"a": {"b": [1, 2]}, "d": "}"}, {"ok": 1}]}},
    {"page": "{\"newcomplex_id\":1,\"x\":\"Ժ\"}{\"newcomplex_id\":2}{\"newcomplex_id\":", "marker": "{\"newcomplex_id\":", "out": {"ok": [{"newcomplex_id": 1, "x": "Ժ"}, {"newcomplex_id": 2}]}},
    {"page": "no marker", "marker": "\"newHouse\":{", "out": {"ok": []}},
    {"page": "\"newHouse\":{\"unterminated\":", "marker": "\"newHouse\":{", "out": {"ok": []}},
    {"page": "\"newHouse\":[1]", "marker": "\"newHouse\":{", "out": {"ok": []}},
  ],
  "etagi_deadline": [
    {"v": 8105, "out": {"ok": "2026-Q1"}},
    {"v": "8105", "out": {"ok": "2026-Q1"}},
    {"v": 8104, "out": {"ok": "2025-Q4"}},
    {"v": 8108, "out": {"ok": "2026-Q4"}},
    {"v": 4000, "out": {"ok": null}},
    {"v": 4001, "out": {"ok": "1000-Q1"}},
    {"v": 4004, "out": {"ok": "1000-Q4"}},
    {"v": 4005, "out": {"ok": "1001-Q1"}},
    {"v": null, "out": {"ok": null}},
    {"v": "x", "out": {"ok": null}},
    {"v": 8105.9, "out": {"ok": "2026-Q1"}},
    {"v": true, "out": {"ok": null}},
    {"v": "8_105", "out": {"ok": "2026-Q1"}},
    {"v": " 8105 ", "out": {"ok": "2026-Q1"}},
    {"v": "", "out": {"ok": null}},
    {"v": 9999, "out": {"ok": "2499-Q3"}},
    {"v": "٨١٠٥", "out": {"ok": "2026-Q1"}},
    {"v": [8105], "out": {"ok": null}},
  ],
  "norm_title": [
    {"v": "Arabkir Residential Complex", "out": {"ok": "arabkir"}},
    {"v": "ЖК «Арабкир»", "out": {"ok": "арабкир"}},
    {"v": "Ռեզիդենս Արաբկիր", "out": {"ok": "արաբկիր"}},
    {"v": "NEW Plaza Club", "out": {"ok": ""}},
    {"v": "A b!", "out": {"ok": "ab"}},
    {"v": "x", "out": {"ok": "x"}},
    {"v": "", "out": {"ok": ""}},
    {"v": "Жилой Комплекс Нор Норк", "out": {"ok": "норнорк"}},
    {"v": "Resıdential İstanbul", "out": {"ok": "istanbul"}},
    {"v": "ARABKIR", "out": {"ok": "arabkir"}},
    {"v": "Բնակելի Համալիր Կենտրոն", "out": {"ok": "կենտրոն"}},
    {"v": "House-of_Words 12", "out": {"ok": "ofwords12"}},
    {"v": "ǅ Title", "out": {"ok": "ǆtitle"}},
    {"v": "Ε Σ", "out": {"ok": "εσ"}},
  ],
  "distance_m": [
    {"a": {"lat": 40.2, "lng": 44.5}, "b": {"lat": 40.2, "lng": 44.5}, "out": {"ok": 0.0}},
    {"a": {"lat": 40.2, "lng": 44.5}, "b": {"lat": 40.2027, "lng": 44.5}, "out": {"ok": 300.563999999695}},
    {"a": {"lat": 40.2, "lng": 44.5}, "b": {"lat": 40.2, "lng": 44.504}, "out": {"ok": 340.103095630245}},
    {"a": {"lat": 40.1, "lng": 44.4}, "b": {"lat": 40.3, "lng": 44.6}, "out": {"ok": 28015.370515906023}},
    {"a": {"lat": 38.9, "lng": 45}, "b": {"lat": 41.2, "lng": 46}, "out": {"ok": 269844.00946228806}},
  ],
  "richness": [{"r": {"source": "a", "source_url": "u", "title": "", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": 2}}, {"r": {"source": "a", "source_url": "u", "title": "T", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 1.0, "lng": 2.0, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "3", "type": null, "phones": [], "email": "", "website": "", "social": {"a": 1}, "images": ["x"], "videos": [], "description": ""}, "out": {"ok": 8}}],
  "same_project": [
    {"a": {"source": "a", "source_url": "u1", "title": "Arabkir Residence", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "b": {"source": "b", "source_url": "u2", "title": "Arabkir", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2005, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": true}},
    {"a": {"source": "a", "source_url": "u1", "title": "Arabkir Residence", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "b": {"source": "b", "source_url": "u2", "title": "Arabkir", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.21, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": false}},
    {"a": {"source": "a", "source_url": "u1", "title": "New", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "b": {"source": "b", "source_url": "u2", "title": "New Plaza", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": false}},
    {"a": {"source": "a", "source_url": "u1", "title": "ЖК Арабкир", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "b": {"source": "b", "source_url": "u2", "title": "арабкир", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": true}},
    {"a": {"source": "a", "source_url": "u1", "title": "Arabkir", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "b": {"source": "b", "source_url": "u2", "title": "Arabkir", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": false}},
    {"a": {"source": "a", "source_url": "u1", "title": "Silver Hills", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "b": {"source": "b", "source_url": "u2", "title": "The Silver Hills Estate", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": true}},
    {"a": {"source": "a", "source_url": "u1", "title": "Abc", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "b": {"source": "b", "source_url": "u2", "title": "Abcd", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, "out": {"ok": false}},
  ],
  "dedupe": [
    {"recs": [{"source": "geoln", "source_url": "https://g/a/", "title": "Arabkir Garden", "developer": "Silva", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": ["i1"], "videos": [], "description": ""}, {"source": "etagi", "source_url": "https://e/a", "title": "ЖК Arabkir Garden", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2003, "lng": 44.5, "price_min_usd_m2": 1200.0, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2027", "status": null, "floors": "9", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "d"}, {"source": "dignisi", "source_url": "https://d/a", "title": "Other", "developer": "", "developer_url": "", "city": "", "district": "", "address": "x", "lat": 40.5, "lng": 44.1, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "dignisi", "source_url": "https://d/b", "title": "Nowhere", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "geoln", "source_url": "HTTPS://G/A", "title": "Arabkir Garden", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "etagi", "source_url": "https://e/b", "title": "Arabkir Garden", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2003, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "", "alt_source_urls": ["old"]}], "out": {"ok": [{"source": "etagi", "source_url": "https://e/a", "title": "ЖК Arabkir Garden", "developer": "Silva", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2003, "lng": 44.5, "price_min_usd_m2": 1200.0, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2027", "status": null, "floors": "9", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": ["i1"], "videos": [], "description": "d", "alt_source_urls": ["https://g/a/"]}, {"source": "dignisi", "source_url": "https://d/a", "title": "Other", "developer": "", "developer_url": "", "city": "", "district": "", "address": "x", "lat": 40.5, "lng": 44.1, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "", "alt_source_urls": []}, {"source": "etagi", "source_url": "https://e/b", "title": "Arabkir Garden", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2003, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "", "alt_source_urls": ["old"]}]}},
    {"recs": [{"source": "a", "source_url": "u1", "title": "Same Name", "developer": "", "developer_url": "", "city": "", "district": "", "address": "a", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "a", "source_url": "u2", "title": "Same Name", "developer": "", "developer_url": "", "city": "", "district": "", "address": "b", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "b", "source_url": "u3", "title": "Same Name", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": ["z"], "videos": [], "description": ""}], "out": {"ok": [{"source": "a", "source_url": "u1", "title": "Same Name", "developer": "", "developer_url": "", "city": "", "district": "", "address": "a", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": ["z"], "videos": [], "description": "", "alt_source_urls": ["u3"]}, {"source": "a", "source_url": "u2", "title": "Same Name", "developer": "", "developer_url": "", "city": "", "district": "", "address": "b", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "", "alt_source_urls": []}]}},
    {"recs": [], "out": {"ok": []}},
    {"recs": [{"source": "a", "source_url": "u1", "title": "T", "developer": "", "developer_url": "", "city": "", "district": "", "address": "Street 1", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "b", "source_url": "u2", "title": "T", "developer": "", "developer_url": "", "city": "", "district": "", "address": "Street 1", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}], "out": {"ok": [{"source": "a", "source_url": "u1", "title": "T", "developer": "", "developer_url": "", "city": "", "district": "", "address": "Street 1", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "", "alt_source_urls": []}, {"source": "b", "source_url": "u2", "title": "T", "developer": "", "developer_url": "", "city": "", "district": "", "address": "Street 1", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "", "alt_source_urls": []}]}},
  ],
  "urljoin": [
    {"base": "https://geoln.com", "url": "/uploads/a.jpg", "out": {"ok": "https://geoln.com/uploads/a.jpg"}},
    {"base": "https://geoln.com", "url": "a.jpg", "out": {"ok": "https://geoln.com/a.jpg"}},
    {"base": "https://geoln.com", "url": "../a.jpg", "out": {"ok": "https://geoln.com/a.jpg"}},
    {"base": "https://geoln.com", "url": "../../../a.jpg", "out": {"ok": "https://geoln.com/a.jpg"}},
    {"base": "https://geoln.com", "url": "./a.jpg", "out": {"ok": "https://geoln.com/a.jpg"}},
    {"base": "https://geoln.com", "url": "//cdn.x.am/p.png", "out": {"ok": "https://cdn.x.am/p.png"}},
    {"base": "https://geoln.com", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "https://geoln.com", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "https://geoln.com", "url": "?q=2", "out": {"ok": "https://geoln.com?q=2"}},
    {"base": "https://geoln.com", "url": "#frag", "out": {"ok": "https://geoln.com#frag"}},
    {"base": "https://geoln.com", "url": "", "out": {"ok": "https://geoln.com"}},
    {"base": "https://geoln.com", "url": ".", "out": {"ok": "https://geoln.com/"}},
    {"base": "https://geoln.com", "url": "..", "out": {"ok": "https://geoln.com/"}},
    {"base": "https://geoln.com", "url": "a/./b/../c", "out": {"ok": "https://geoln.com/a/c"}},
    {"base": "https://geoln.com", "url": "a//b", "out": {"ok": "https://geoln.com/a/b"}},
    {"base": "https://geoln.com", "url": "/a b/é.jpg", "out": {"ok": "https://geoln.com/a b/é.jpg"}},
    {"base": "https://geoln.com", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "https://geoln.com", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "https://geoln.com", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "https://geoln.com", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "https://geoln.com", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "https://geoln.com", "url": "a.jpg?x=1#y", "out": {"ok": "https://geoln.com/a.jpg?x=1#y"}},
    {"base": "https://geoln.com", "url": ";p=1", "out": {"ok": "https://geoln.com/;p=1"}},
    {"base": "https://geoln.com", "url": "x;y/z", "out": {"ok": "https://geoln.com/x;y/z"}},
    {"base": "https://geoln.com", "url": "/a;b/c", "out": {"ok": "https://geoln.com/a;b/c"}},
    {"base": "https://geoln.com", "url": "HTTPS://UP.am/x", "out": {"ok": "https://UP.am/x"}},
    {"base": "https://geoln.com", "url": " /lead.jpg", "out": {"ok": "https://geoln.com/lead.jpg"}},
    {"base": "https://geoln.com", "url": "\t/tab.jpg", "out": {"ok": "https://geoln.com/tab.jpg"}},
    {"base": "https://ac-box.com", "url": "/uploads/a.jpg", "out": {"ok": "https://ac-box.com/uploads/a.jpg"}},
    {"base": "https://ac-box.com", "url": "a.jpg", "out": {"ok": "https://ac-box.com/a.jpg"}},
    {"base": "https://ac-box.com", "url": "../a.jpg", "out": {"ok": "https://ac-box.com/a.jpg"}},
    {"base": "https://ac-box.com", "url": "../../../a.jpg", "out": {"ok": "https://ac-box.com/a.jpg"}},
    {"base": "https://ac-box.com", "url": "./a.jpg", "out": {"ok": "https://ac-box.com/a.jpg"}},
    {"base": "https://ac-box.com", "url": "//cdn.x.am/p.png", "out": {"ok": "https://cdn.x.am/p.png"}},
    {"base": "https://ac-box.com", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "https://ac-box.com", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "https://ac-box.com", "url": "?q=2", "out": {"ok": "https://ac-box.com?q=2"}},
    {"base": "https://ac-box.com", "url": "#frag", "out": {"ok": "https://ac-box.com#frag"}},
    {"base": "https://ac-box.com", "url": "", "out": {"ok": "https://ac-box.com"}},
    {"base": "https://ac-box.com", "url": ".", "out": {"ok": "https://ac-box.com/"}},
    {"base": "https://ac-box.com", "url": "..", "out": {"ok": "https://ac-box.com/"}},
    {"base": "https://ac-box.com", "url": "a/./b/../c", "out": {"ok": "https://ac-box.com/a/c"}},
    {"base": "https://ac-box.com", "url": "a//b", "out": {"ok": "https://ac-box.com/a/b"}},
    {"base": "https://ac-box.com", "url": "/a b/é.jpg", "out": {"ok": "https://ac-box.com/a b/é.jpg"}},
    {"base": "https://ac-box.com", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "https://ac-box.com", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "https://ac-box.com", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "https://ac-box.com", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "https://ac-box.com", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "https://ac-box.com", "url": "a.jpg?x=1#y", "out": {"ok": "https://ac-box.com/a.jpg?x=1#y"}},
    {"base": "https://ac-box.com", "url": ";p=1", "out": {"ok": "https://ac-box.com/;p=1"}},
    {"base": "https://ac-box.com", "url": "x;y/z", "out": {"ok": "https://ac-box.com/x;y/z"}},
    {"base": "https://ac-box.com", "url": "/a;b/c", "out": {"ok": "https://ac-box.com/a;b/c"}},
    {"base": "https://ac-box.com", "url": "HTTPS://UP.am/x", "out": {"ok": "https://UP.am/x"}},
    {"base": "https://ac-box.com", "url": " /lead.jpg", "out": {"ok": "https://ac-box.com/lead.jpg"}},
    {"base": "https://ac-box.com", "url": "\t/tab.jpg", "out": {"ok": "https://ac-box.com/tab.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "/uploads/a.jpg", "out": {"ok": "https://x.am/uploads/a.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "a.jpg", "out": {"ok": "https://x.am/a/b/a.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "../a.jpg", "out": {"ok": "https://x.am/a/a.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "../../../a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "./a.jpg", "out": {"ok": "https://x.am/a/b/a.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "//cdn.x.am/p.png", "out": {"ok": "https://cdn.x.am/p.png"}},
    {"base": "https://x.am/a/b/c.html", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "https://x.am/a/b/c.html", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "https://x.am/a/b/c.html", "url": "?q=2", "out": {"ok": "https://x.am/a/b/c.html?q=2"}},
    {"base": "https://x.am/a/b/c.html", "url": "#frag", "out": {"ok": "https://x.am/a/b/c.html#frag"}},
    {"base": "https://x.am/a/b/c.html", "url": "", "out": {"ok": "https://x.am/a/b/c.html"}},
    {"base": "https://x.am/a/b/c.html", "url": ".", "out": {"ok": "https://x.am/a/b/"}},
    {"base": "https://x.am/a/b/c.html", "url": "..", "out": {"ok": "https://x.am/a/"}},
    {"base": "https://x.am/a/b/c.html", "url": "a/./b/../c", "out": {"ok": "https://x.am/a/b/a/c"}},
    {"base": "https://x.am/a/b/c.html", "url": "a//b", "out": {"ok": "https://x.am/a/b/a/b"}},
    {"base": "https://x.am/a/b/c.html", "url": "/a b/é.jpg", "out": {"ok": "https://x.am/a b/é.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "https://x.am/a/b/c.html", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "https://x.am/a/b/c.html", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "https://x.am/a/b/c.html", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "https://x.am/a/b/c.html", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "https://x.am/a/b/c.html", "url": "a.jpg?x=1#y", "out": {"ok": "https://x.am/a/b/a.jpg?x=1#y"}},
    {"base": "https://x.am/a/b/c.html", "url": ";p=1", "out": {"ok": "https://x.am/a/b/;p=1"}},
    {"base": "https://x.am/a/b/c.html", "url": "x;y/z", "out": {"ok": "https://x.am/a/b/x;y/z"}},
    {"base": "https://x.am/a/b/c.html", "url": "/a;b/c", "out": {"ok": "https://x.am/a;b/c"}},
    {"base": "https://x.am/a/b/c.html", "url": "HTTPS://UP.am/x", "out": {"ok": "https://UP.am/x"}},
    {"base": "https://x.am/a/b/c.html", "url": " /lead.jpg", "out": {"ok": "https://x.am/lead.jpg"}},
    {"base": "https://x.am/a/b/c.html", "url": "\t/tab.jpg", "out": {"ok": "https://x.am/tab.jpg"}},
    {"base": "https://x.am/a/b/", "url": "/uploads/a.jpg", "out": {"ok": "https://x.am/uploads/a.jpg"}},
    {"base": "https://x.am/a/b/", "url": "a.jpg", "out": {"ok": "https://x.am/a/b/a.jpg"}},
    {"base": "https://x.am/a/b/", "url": "../a.jpg", "out": {"ok": "https://x.am/a/a.jpg"}},
    {"base": "https://x.am/a/b/", "url": "../../../a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am/a/b/", "url": "./a.jpg", "out": {"ok": "https://x.am/a/b/a.jpg"}},
    {"base": "https://x.am/a/b/", "url": "//cdn.x.am/p.png", "out": {"ok": "https://cdn.x.am/p.png"}},
    {"base": "https://x.am/a/b/", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "https://x.am/a/b/", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "https://x.am/a/b/", "url": "?q=2", "out": {"ok": "https://x.am/a/b/?q=2"}},
    {"base": "https://x.am/a/b/", "url": "#frag", "out": {"ok": "https://x.am/a/b/#frag"}},
    {"base": "https://x.am/a/b/", "url": "", "out": {"ok": "https://x.am/a/b/"}},
    {"base": "https://x.am/a/b/", "url": ".", "out": {"ok": "https://x.am/a/b/"}},
    {"base": "https://x.am/a/b/", "url": "..", "out": {"ok": "https://x.am/a/"}},
    {"base": "https://x.am/a/b/", "url": "a/./b/../c", "out": {"ok": "https://x.am/a/b/a/c"}},
    {"base": "https://x.am/a/b/", "url": "a//b", "out": {"ok": "https://x.am/a/b/a/b"}},
    {"base": "https://x.am/a/b/", "url": "/a b/é.jpg", "out": {"ok": "https://x.am/a b/é.jpg"}},
    {"base": "https://x.am/a/b/", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "https://x.am/a/b/", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "https://x.am/a/b/", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "https://x.am/a/b/", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "https://x.am/a/b/", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "https://x.am/a/b/", "url": "a.jpg?x=1#y", "out": {"ok": "https://x.am/a/b/a.jpg?x=1#y"}},
    {"base": "https://x.am/a/b/", "url": ";p=1", "out": {"ok": "https://x.am/a/b/;p=1"}},
    {"base": "https://x.am/a/b/", "url": "x;y/z", "out": {"ok": "https://x.am/a/b/x;y/z"}},
    {"base": "https://x.am/a/b/", "url": "/a;b/c", "out": {"ok": "https://x.am/a;b/c"}},
    {"base": "https://x.am/a/b/", "url": "HTTPS://UP.am/x", "out": {"ok": "https://UP.am/x"}},
    {"base": "https://x.am/a/b/", "url": " /lead.jpg", "out": {"ok": "https://x.am/lead.jpg"}},
    {"base": "https://x.am/a/b/", "url": "\t/tab.jpg", "out": {"ok": "https://x.am/tab.jpg"}},
    {"base": "https://x.am", "url": "/uploads/a.jpg", "out": {"ok": "https://x.am/uploads/a.jpg"}},
    {"base": "https://x.am", "url": "a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am", "url": "../a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am", "url": "../../../a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am", "url": "./a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am", "url": "//cdn.x.am/p.png", "out": {"ok": "https://cdn.x.am/p.png"}},
    {"base": "https://x.am", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "https://x.am", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "https://x.am", "url": "?q=2", "out": {"ok": "https://x.am?q=2"}},
    {"base": "https://x.am", "url": "#frag", "out": {"ok": "https://x.am#frag"}},
    {"base": "https://x.am", "url": "", "out": {"ok": "https://x.am"}},
    {"base": "https://x.am", "url": ".", "out": {"ok": "https://x.am/"}},
    {"base": "https://x.am", "url": "..", "out": {"ok": "https://x.am/"}},
    {"base": "https://x.am", "url": "a/./b/../c", "out": {"ok": "https://x.am/a/c"}},
    {"base": "https://x.am", "url": "a//b", "out": {"ok": "https://x.am/a/b"}},
    {"base": "https://x.am", "url": "/a b/é.jpg", "out": {"ok": "https://x.am/a b/é.jpg"}},
    {"base": "https://x.am", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "https://x.am", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "https://x.am", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "https://x.am", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "https://x.am", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "https://x.am", "url": "a.jpg?x=1#y", "out": {"ok": "https://x.am/a.jpg?x=1#y"}},
    {"base": "https://x.am", "url": ";p=1", "out": {"ok": "https://x.am/;p=1"}},
    {"base": "https://x.am", "url": "x;y/z", "out": {"ok": "https://x.am/x;y/z"}},
    {"base": "https://x.am", "url": "/a;b/c", "out": {"ok": "https://x.am/a;b/c"}},
    {"base": "https://x.am", "url": "HTTPS://UP.am/x", "out": {"ok": "https://UP.am/x"}},
    {"base": "https://x.am", "url": " /lead.jpg", "out": {"ok": "https://x.am/lead.jpg"}},
    {"base": "https://x.am", "url": "\t/tab.jpg", "out": {"ok": "https://x.am/tab.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "/uploads/a.jpg", "out": {"ok": "https://x.am/uploads/a.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "../a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "../../../a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "./a.jpg", "out": {"ok": "https://x.am/a.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "//cdn.x.am/p.png", "out": {"ok": "https://cdn.x.am/p.png"}},
    {"base": "https://x.am/a?q=1#f", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "https://x.am/a?q=1#f", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "https://x.am/a?q=1#f", "url": "?q=2", "out": {"ok": "https://x.am/a?q=2"}},
    {"base": "https://x.am/a?q=1#f", "url": "#frag", "out": {"ok": "https://x.am/a?q=1#frag"}},
    {"base": "https://x.am/a?q=1#f", "url": "", "out": {"ok": "https://x.am/a?q=1#f"}},
    {"base": "https://x.am/a?q=1#f", "url": ".", "out": {"ok": "https://x.am/"}},
    {"base": "https://x.am/a?q=1#f", "url": "..", "out": {"ok": "https://x.am/"}},
    {"base": "https://x.am/a?q=1#f", "url": "a/./b/../c", "out": {"ok": "https://x.am/a/c"}},
    {"base": "https://x.am/a?q=1#f", "url": "a//b", "out": {"ok": "https://x.am/a/b"}},
    {"base": "https://x.am/a?q=1#f", "url": "/a b/é.jpg", "out": {"ok": "https://x.am/a b/é.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "https://x.am/a?q=1#f", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "https://x.am/a?q=1#f", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "https://x.am/a?q=1#f", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "https://x.am/a?q=1#f", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "https://x.am/a?q=1#f", "url": "a.jpg?x=1#y", "out": {"ok": "https://x.am/a.jpg?x=1#y"}},
    {"base": "https://x.am/a?q=1#f", "url": ";p=1", "out": {"ok": "https://x.am/;p=1"}},
    {"base": "https://x.am/a?q=1#f", "url": "x;y/z", "out": {"ok": "https://x.am/x;y/z"}},
    {"base": "https://x.am/a?q=1#f", "url": "/a;b/c", "out": {"ok": "https://x.am/a;b/c"}},
    {"base": "https://x.am/a?q=1#f", "url": "HTTPS://UP.am/x", "out": {"ok": "https://UP.am/x"}},
    {"base": "https://x.am/a?q=1#f", "url": " /lead.jpg", "out": {"ok": "https://x.am/lead.jpg"}},
    {"base": "https://x.am/a?q=1#f", "url": "\t/tab.jpg", "out": {"ok": "https://x.am/tab.jpg"}},
    {"base": "http://x.am/a/b", "url": "/uploads/a.jpg", "out": {"ok": "http://x.am/uploads/a.jpg"}},
    {"base": "http://x.am/a/b", "url": "a.jpg", "out": {"ok": "http://x.am/a/a.jpg"}},
    {"base": "http://x.am/a/b", "url": "../a.jpg", "out": {"ok": "http://x.am/a.jpg"}},
    {"base": "http://x.am/a/b", "url": "../../../a.jpg", "out": {"ok": "http://x.am/a.jpg"}},
    {"base": "http://x.am/a/b", "url": "./a.jpg", "out": {"ok": "http://x.am/a/a.jpg"}},
    {"base": "http://x.am/a/b", "url": "//cdn.x.am/p.png", "out": {"ok": "http://cdn.x.am/p.png"}},
    {"base": "http://x.am/a/b", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "http://x.am/a/b", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "http://x.am/a/b", "url": "?q=2", "out": {"ok": "http://x.am/a/b?q=2"}},
    {"base": "http://x.am/a/b", "url": "#frag", "out": {"ok": "http://x.am/a/b#frag"}},
    {"base": "http://x.am/a/b", "url": "", "out": {"ok": "http://x.am/a/b"}},
    {"base": "http://x.am/a/b", "url": ".", "out": {"ok": "http://x.am/a/"}},
    {"base": "http://x.am/a/b", "url": "..", "out": {"ok": "http://x.am/"}},
    {"base": "http://x.am/a/b", "url": "a/./b/../c", "out": {"ok": "http://x.am/a/a/c"}},
    {"base": "http://x.am/a/b", "url": "a//b", "out": {"ok": "http://x.am/a/a/b"}},
    {"base": "http://x.am/a/b", "url": "/a b/é.jpg", "out": {"ok": "http://x.am/a b/é.jpg"}},
    {"base": "http://x.am/a/b", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "http://x.am/a/b", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "http://x.am/a/b", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "http://x.am/a/b", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "http://x.am/a/b", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "http://x.am/a/b", "url": "a.jpg?x=1#y", "out": {"ok": "http://x.am/a/a.jpg?x=1#y"}},
    {"base": "http://x.am/a/b", "url": ";p=1", "out": {"ok": "http://x.am/a/;p=1"}},
    {"base": "http://x.am/a/b", "url": "x;y/z", "out": {"ok": "http://x.am/a/x;y/z"}},
    {"base": "http://x.am/a/b", "url": "/a;b/c", "out": {"ok": "http://x.am/a;b/c"}},
    {"base": "http://x.am/a/b", "url": "HTTPS://UP.am/x", "out": {"ok": "HTTPS://UP.am/x"}},
    {"base": "http://x.am/a/b", "url": " /lead.jpg", "out": {"ok": "http://x.am/lead.jpg"}},
    {"base": "http://x.am/a/b", "url": "\t/tab.jpg", "out": {"ok": "http://x.am/tab.jpg"}},
    {"base": "https://X.am/a b/é", "url": "/uploads/a.jpg", "out": {"ok": "https://X.am/uploads/a.jpg"}},
    {"base": "https://X.am/a b/é", "url": "a.jpg", "out": {"ok": "https://X.am/a b/a.jpg"}},
    {"base": "https://X.am/a b/é", "url": "../a.jpg", "out": {"ok": "https://X.am/a.jpg"}},
    {"base": "https://X.am/a b/é", "url": "../../../a.jpg", "out": {"ok": "https://X.am/a.jpg"}},
    {"base": "https://X.am/a b/é", "url": "./a.jpg", "out": {"ok": "https://X.am/a b/a.jpg"}},
    {"base": "https://X.am/a b/é", "url": "//cdn.x.am/p.png", "out": {"ok": "https://cdn.x.am/p.png"}},
    {"base": "https://X.am/a b/é", "url": "https://other.com/z", "out": {"ok": "https://other.com/z"}},
    {"base": "https://X.am/a b/é", "url": "http://x.am/q", "out": {"ok": "http://x.am/q"}},
    {"base": "https://X.am/a b/é", "url": "?q=2", "out": {"ok": "https://X.am/a b/é?q=2"}},
    {"base": "https://X.am/a b/é", "url": "#frag", "out": {"ok": "https://X.am/a b/é#frag"}},
    {"base": "https://X.am/a b/é", "url": "", "out": {"ok": "https://X.am/a b/é"}},
    {"base": "https://X.am/a b/é", "url": ".", "out": {"ok": "https://X.am/a b/"}},
    {"base": "https://X.am/a b/é", "url": "..", "out": {"ok": "https://X.am/"}},
    {"base": "https://X.am/a b/é", "url": "a/./b/../c", "out": {"ok": "https://X.am/a b/a/c"}},
    {"base": "https://X.am/a b/é", "url": "a//b", "out": {"ok": "https://X.am/a b/a/b"}},
    {"base": "https://X.am/a b/é", "url": "/a b/é.jpg", "out": {"ok": "https://X.am/a b/é.jpg"}},
    {"base": "https://X.am/a b/é", "url": "mailto:x@y.am", "out": {"ok": "mailto:x@y.am"}},
    {"base": "https://X.am/a b/é", "url": "data:image/png;base64,AAA", "out": {"ok": "data:image/png;base64,AAA"}},
    {"base": "https://X.am/a b/é", "url": "javascript:void(0)", "out": {"ok": "javascript:void(0)"}},
    {"base": "https://X.am/a b/é", "url": "tel:+37411", "out": {"ok": "tel:+37411"}},
    {"base": "https://X.am/a b/é", "url": "ftp://f/x", "out": {"ok": "ftp://f/x"}},
    {"base": "https://X.am/a b/é", "url": "a.jpg?x=1#y", "out": {"ok": "https://X.am/a b/a.jpg?x=1#y"}},
    {"base": "https://X.am/a b/é", "url": ";p=1", "out": {"ok": "https://X.am/a b/;p=1"}},
    {"base": "https://X.am/a b/é", "url": "x;y/z", "out": {"ok": "https://X.am/a b/x;y/z"}},
    {"base": "https://X.am/a b/é", "url": "/a;b/c", "out": {"ok": "https://X.am/a;b/c"}},
    {"base": "https://X.am/a b/é", "url": "HTTPS://UP.am/x", "out": {"ok": "https://UP.am/x"}},
    {"base": "https://X.am/a b/é", "url": " /lead.jpg", "out": {"ok": "https://X.am/lead.jpg"}},
    {"base": "https://X.am/a b/é", "url": "\t/tab.jpg", "out": {"ok": "https://X.am/tab.jpg"}},
  ],
  "urlparse": [
    {"url": "https://geoln.com/ru/armenia/yerevan/x", "out": {"ok": ["https", "geoln.com", "/ru/armenia/yerevan/x", "", "", ""]}},
    {"url": "https://user:pw@Host.am:8080/p;a=1/q?x#y", "out": {"ok": ["https", "user:pw@Host.am:8080", "/p;a=1/q", "", "x", "y"]}},
    {"url": "//h/p", "out": {"ok": ["", "h", "/p", "", "", ""]}},
    {"url": "/rel", "out": {"ok": ["", "", "/rel", "", "", ""]}},
    {"url": "mailto:a@b", "out": {"ok": ["mailto", "", "a@b", "", "", ""]}},
    {"url": "HTTP://X.am", "out": {"ok": ["http", "X.am", "", "", "", ""]}},
    {"url": "x.am/path", "out": {"ok": ["", "", "x.am/path", "", "", ""]}},
    {"url": "https://x.am", "out": {"ok": ["https", "x.am", "", "", "", ""]}},
    {"url": "https://x.am?q", "out": {"ok": ["https", "x.am", "", "", "q", ""]}},
    {"url": "tel:+3741", "out": {"ok": ["tel", "", "+3741", "", "", ""]}},
    {"url": "   https://sp.am/", "out": {"ok": ["https", "sp.am", "/", "", "", ""]}},
    {"url": "https://a.am/p;q?r;s", "out": {"ok": ["https", "a.am", "/p", "q", "r;s", ""]}},
  ],
  "unescape": [
    {"s": "&Aacute", "out": "Á"},
    {"s": "&acirc;", "out": "â"},
    {"s": "&Agrave", "out": "À"},
    {"s": "&amp", "out": "&"},
    {"s": "&angmsd;", "out": "∡"},
    {"s": "&angsph;", "out": "∢"},
    {"s": "&apos;", "out": "'"},
    {"s": "&asymp;", "out": "≈"},
    {"s": "&backcong;", "out": "≌"},
    {"s": "&bbrktbrk;", "out": "⎶"},
    {"s": "&Beta;", "out": "Β"},
    {"s": "&bigsqcup;", "out": "⨆"},
    {"s": "&blacktriangleleft;", "out": "◂"},
    {"s": "&bopf;", "out": "𝕓"},
    {"s": "&boxdr;", "out": "┌"},
    {"s": "&boxplus;", "out": "⊞"},
    {"s": "&boxVH;", "out": "╬"},
    {"s": "&bprime;", "out": "‵"},
    {"s": "&bsolhsub;", "out": "⟈"},
    {"s": "&capand;", "out": "⩄"},
    {"s": "&ccaron;", "out": "č"},
    {"s": "&cedil", "out": "¸"},
    {"s": "&check;", "out": "✓"},
    {"s": "&CircleDot;", "out": "⊙"},
    {"s": "&CloseCurlyDoubleQuote;", "out": "”"},
    {"s": "&compfn;", "out": "∘"},
    {"s": "&Coproduct;", "out": "∐"},
    {"s": "&csub;", "out": "⫏"},
    {"s": "&cup;", "out": "∪"},
    {"s": "&curlyvee;", "out": "⋎"},
    {"s": "&dagger;", "out": "†"},
    {"s": "&Dcy;", "out": "Д"},
    {"s": "&delta;", "out": "δ"},
    {"s": "&DiacriticalTilde;", "out": "˜"},
    {"s": "&divide;", "out": "÷"},
    {"s": "&DotDot;", "out": "⃜"},
    {"s": "&DoubleLeftRightArrow;", "out": "⇔"},
    {"s": "&downarrow;", "out": "↓"},
    {"s": "&DownRightVector;", "out": "⇁"},
    {"s": "&Dstrok;", "out": "Đ"},
    {"s": "&eacute", "out": "é"},
    {"s": "&Ecy;", "out": "Э"},
    {"s": "&egrave", "out": "è"},
    {"s": "&emacr;", "out": "ē"},
    {"s": "&Eogon;", "out": "Ę"},
    {"s": "&eqcolon;", "out": "≕"},
    {"s": "&erarr;", "out": "⥱"},
    {"s": "&eth;", "out": "ð"},
    {"s": "&fallingdotseq;", "out": "≒"},
    {"s": "&fjlig;", "out": "fj"},
    {"s": "&fpartint;", "out": "⨍"},
    {"s": "&frac34;", "out": "¾"},
    {"s": "&Gamma;", "out": "Γ"},
    {"s": "&Gdot;", "out": "Ġ"},
    {"s": "&gesdoto;", "out": "⪂"},
    {"s": "&gl;", "out": "≷"},
    {"s": "&gopf;", "out": "𝕘"},
    {"s": "&gsime;", "out": "⪎"},
    {"s": "&gtrapprox;", "out": "⪆"},
    {"s": "&hamilt;", "out": "ℋ"},
    {"s": "&heartsuit;", "out": "♥"},
    {"s": "&Hopf;", "out": "ℍ"},
    {"s": "&hyphen;", "out": "‐"},
    {"s": "&Idot;", "out": "İ"},
    {"s": "&ii;", "out": "ⅈ"},
    {"s": "&imagline;", "out": "ℐ"},
    {"s": "&int;", "out": "∫"},
    {"s": "&Iogon;", "out": "Į"},
    {"s": "&isindot;", "out": "⋵"},
    {"s": "&Iuml;", "out": "Ï"},
    {"s": "&jscr;", "out": "𝒿"},
    {"s": "&Kfr;", "out": "𝔎"},
    {"s": "&Lacute;", "out": "Ĺ"},
    {"s": "&laquo", "out": "«"},
    {"s": "&larrtl;", "out": "↢"},
    {"s": "&lbrksld;", "out": "⦏"},
    {"s": "&ldquor;", "out": "„"},
    {"s": "&leftarrowtail;", "out": "↢"},
    {"s": "&leftrightarrow;", "out": "↔"},
    {"s": "&LeftUpDownVector;", "out": "⥑"},
    {"s": "&lescc;", "out": "⪨"},
    {"s": "&LessGreater;", "out": "≶"},
    {"s": "&lHar;", "out": "⥢"},
    {"s": "&llhard;", "out": "⥫"},
    {"s": "&lnsim;", "out": "⋦"},
    {"s": "&Longrightarrow;", "out": "⟹"},
    {"s": "&LowerRightArrow;", "out": "↘"},
    {"s": "&lsaquo;", "out": "‹"},
    {"s": "&lstrok;", "out": "ł"},
    {"s": "&ltquest;", "out": "⩻"},
    {"s": "&malt;", "out": "✠"},
    {"s": "&mdash;", "out": "—"},
    {"s": "&midcir;", "out": "⫰"},
    {"s": "&Mopf;", "out": "𝕄"},
    {"s": "&nacute;", "out": "ń"},
    {"s": "&nbump;", "out": "≎̸"},
    {"s": "&ndash;", "out": "–"},
    {"s": "&nesear;", "out": "⤨"},
    {"s": "&ngeqq;", "out": "≧̸"},
    {"s": "&ni;", "out": "∋"},
    {"s": "&nleftarrow;", "out": "↚"},
    {"s": "&nltri;", "out": "⋪"},
    {"s": "&NotCupCap;", "out": "≭"},
    {"s": "&NotGreaterTilde;", "out": "≵"},
    {"s": "&NotLess;", "out": "≮"},
    {"s": "&NotPrecedes;", "out": "⊀"},
    {"s": "&NotSubsetEqual;", "out": "⊈"},
    {"s": "&npar;", "out": "∦"},
    {"s": "&nrarrc;", "out": "⤳̸"},
    {"s": "&nshortparallel;", "out": "∦"},
    {"s": "&nsubseteq;", "out": "⊈"},
    {"s": "&ntilde", "out": "ñ"},
    {"s": "&numsp;", "out": " "},
    {"s": "&nvlt;", "out": "<⃒"},
    {"s": "&Oacute;", "out": "Ó"},
    {"s": "&odblac;", "out": "ő"},
    {"s": "&Ograve;", "out": "Ò"},
    {"s": "&omacr;", "out": "ō"},
    {"s": "&operp;", "out": "⦹"},
    {"s": "&origof;", "out": "⊶"},
    {"s": "&Otilde", "out": "Õ"},
    {"s": "&OverBar;", "out": "‾"},
    {"s": "&Pcy;", "out": "П"},
    {"s": "&phmmat;", "out": "ℳ"},
    {"s": "&pluscir;", "out": "⨢"},
    {"s": "&Popf;", "out": "ℙ"},
    {"s": "&preccurlyeq;", "out": "≼"},
    {"s": "&primes;", "out": "ℙ"},
    {"s": "&propto;", "out": "∝"},
    {"s": "&qopf;", "out": "𝕢"},
    {"s": "&rAarr;", "out": "⇛"},
    {"s": "&raquo;", "out": "»"},
    {"s": "&rarrsim;", "out": "⥴"},
    {"s": "&rbrace;", "out": "}"},
    {"s": "&rcy;", "out": "р"},
    {"s": "&REG", "out": "®"},
    {"s": "&rhard;", "out": "⇁"},
    {"s": "&rightarrowtail;", "out": "↣"},
    {"s": "&rightsquigarrow;", "out": "↝"},
    {"s": "&RightVector;", "out": "⇀"},
    {"s": "&robrk;", "out": "⟧"},
    {"s": "&rsaquo;", "out": "›"},
    {"s": "&rtrif;", "out": "▸"},
    {"s": "&scaron;", "out": "š"},
    {"s": "&scsim;", "out": "≿"},
    {"s": "&semi;", "out": ";"},
    {"s": "&shcy;", "out": "ш"},
    {"s": "&sigmav;", "out": "ς"},
    {"s": "&slarr;", "out": "←"},
    {"s": "&sol;", "out": "/"},
    {"s": "&Sqrt;", "out": "√"},
    {"s": "&SquareIntersection;", "out": "⊓"},
    {"s": "&ssmile;", "out": "⌣"},
    {"s": "&sube;", "out": "⊆"},
    {"s": "&subsetneq;", "out": "⊊"},
    {"s": "&succeq;", "out": "⪰"},
    {"s": "&sup2;", "out": "²"},
    {"s": "&suphsol;", "out": "⟉"},
    {"s": "&supsetneqq;", "out": "⫌"},
    {"s": "&target;", "out": "⌖"},
    {"s": "&Tfr;", "out": "𝔗"},
    {"s": "&thinsp;", "out": " "},
    {"s": "&TildeTilde;", "out": "≈"},
    {"s": "&topf;", "out": "𝕥"},
    {"s": "&trianglerighteq;", "out": "⊵"},
    {"s": "&tscy;", "out": "ц"},
    {"s": "&Uarr;", "out": "↟"},
    {"s": "&Ucy;", "out": "У"},
    {"s": "&ugrave;", "out": "ù"},
    {"s": "&uml;", "out": "¨"},
    {"s": "&Uparrow;", "out": "⇑"},
    {"s": "&UpperRightArrow;", "out": "↗"},
    {"s": "&Uring;", "out": "Ů"},
    {"s": "&uuml", "out": "ü"},
    {"s": "&varr;", "out": "↕"},
    {"s": "&vBarv;", "out": "⫩"},
    {"s": "&vellip;", "out": "⋮"},
    {"s": "&vltri;", "out": "⊲"},
    {"s": "&vsupne;", "out": "⊋︀"},
    {"s": "&Wopf;", "out": "𝕎"},
    {"s": "&xfr;", "out": "𝔵"},
    {"s": "&xoplus;", "out": "⨁"},
    {"s": "&yacute", "out": "ý"},
    {"s": "&yfr;", "out": "𝔶"},
    {"s": "&Zacute;", "out": "Ź"},
    {"s": "&Zfr;", "out": "ℨ"},
    {"s": "&#0;", "out": "�"},
    {"s": "&#1;", "out": ""},
    {"s": "&#2;", "out": ""},
    {"s": "&#3;", "out": ""},
    {"s": "&#4;", "out": ""},
    {"s": "&#5;", "out": ""},
    {"s": "&#6;", "out": ""},
    {"s": "&#7;", "out": ""},
    {"s": "&#8;", "out": ""},
    {"s": "&#9;", "out": "\t"},
    {"s": "&#10;", "out": "\n"},
    {"s": "&#11;", "out": ""},
    {"s": "&#12;", "out": "\f"},
    {"s": "&#13;", "out": "\r"},
    {"s": "&#14;", "out": ""},
    {"s": "&#15;", "out": ""},
    {"s": "&#16;", "out": ""},
    {"s": "&#17;", "out": ""},
    {"s": "&#18;", "out": ""},
    {"s": "&#19;", "out": ""},
    {"s": "&#20;", "out": ""},
    {"s": "&#21;", "out": ""},
    {"s": "&#22;", "out": ""},
    {"s": "&#23;", "out": ""},
    {"s": "&#24;", "out": ""},
    {"s": "&#25;", "out": ""},
    {"s": "&#26;", "out": ""},
    {"s": "&#27;", "out": ""},
    {"s": "&#28;", "out": ""},
    {"s": "&#29;", "out": ""},
    {"s": "&#30;", "out": ""},
    {"s": "&#31;", "out": ""},
    {"s": "&#32;", "out": " "},
    {"s": "&#33;", "out": "!"},
    {"s": "&#34;", "out": "\""},
    {"s": "&#35;", "out": "#"},
    {"s": "&#36;", "out": "$"},
    {"s": "&#37;", "out": "%"},
    {"s": "&#38;", "out": "&"},
    {"s": "&#39;", "out": "'"},
    {"s": "&#40;", "out": "("},
    {"s": "&#41;", "out": ")"},
    {"s": "&#42;", "out": "*"},
    {"s": "&#43;", "out": "+"},
    {"s": "&#44;", "out": ","},
    {"s": "&#45;", "out": "-"},
    {"s": "&#46;", "out": "."},
    {"s": "&#47;", "out": "/"},
    {"s": "&#48;", "out": "0"},
    {"s": "&#49;", "out": "1"},
    {"s": "&#50;", "out": "2"},
    {"s": "&#51;", "out": "3"},
    {"s": "&#52;", "out": "4"},
    {"s": "&#53;", "out": "5"},
    {"s": "&#54;", "out": "6"},
    {"s": "&#55;", "out": "7"},
    {"s": "&#56;", "out": "8"},
    {"s": "&#57;", "out": "9"},
    {"s": "&#58;", "out": ":"},
    {"s": "&#59;", "out": ";"},
    {"s": "&#60;", "out": "<"},
    {"s": "&#61;", "out": "="},
    {"s": "&#62;", "out": ">"},
    {"s": "&#63;", "out": "?"},
    {"s": "&#64;", "out": "@"},
    {"s": "&#65;", "out": "A"},
    {"s": "&#66;", "out": "B"},
    {"s": "&#67;", "out": "C"},
    {"s": "&#68;", "out": "D"},
    {"s": "&#69;", "out": "E"},
    {"s": "&#70;", "out": "F"},
    {"s": "&#71;", "out": "G"},
    {"s": "&#72;", "out": "H"},
    {"s": "&#73;", "out": "I"},
    {"s": "&#74;", "out": "J"},
    {"s": "&#75;", "out": "K"},
    {"s": "&#76;", "out": "L"},
    {"s": "&#77;", "out": "M"},
    {"s": "&#78;", "out": "N"},
    {"s": "&#79;", "out": "O"},
    {"s": "&#80;", "out": "P"},
    {"s": "&#81;", "out": "Q"},
    {"s": "&#82;", "out": "R"},
    {"s": "&#83;", "out": "S"},
    {"s": "&#84;", "out": "T"},
    {"s": "&#85;", "out": "U"},
    {"s": "&#86;", "out": "V"},
    {"s": "&#87;", "out": "W"},
    {"s": "&#88;", "out": "X"},
    {"s": "&#89;", "out": "Y"},
    {"s": "&#90;", "out": "Z"},
    {"s": "&#91;", "out": "["},
    {"s": "&#92;", "out": "\\"},
    {"s": "&#93;", "out": "]"},
    {"s": "&#94;", "out": "^"},
    {"s": "&#95;", "out": "_"},
    {"s": "&#96;", "out": "`"},
    {"s": "&#97;", "out": "a"},
    {"s": "&#98;", "out": "b"},
    {"s": "&#99;", "out": "c"},
    {"s": "&#100;", "out": "d"},
    {"s": "&#101;", "out": "e"},
    {"s": "&#102;", "out": "f"},
    {"s": "&#103;", "out": "g"},
    {"s": "&#104;", "out": "h"},
    {"s": "&#105;", "out": "i"},
    {"s": "&#106;", "out": "j"},
    {"s": "&#107;", "out": "k"},
    {"s": "&#108;", "out": "l"},
    {"s": "&#109;", "out": "m"},
    {"s": "&#110;", "out": "n"},
    {"s": "&#111;", "out": "o"},
    {"s": "&#112;", "out": "p"},
    {"s": "&#113;", "out": "q"},
    {"s": "&#114;", "out": "r"},
    {"s": "&#115;", "out": "s"},
    {"s": "&#116;", "out": "t"},
    {"s": "&#117;", "out": "u"},
    {"s": "&#118;", "out": "v"},
    {"s": "&#119;", "out": "w"},
    {"s": "&#120;", "out": "x"},
    {"s": "&#121;", "out": "y"},
    {"s": "&#122;", "out": "z"},
    {"s": "&#123;", "out": "{"},
    {"s": "&#124;", "out": "|"},
    {"s": "&#125;", "out": "}"},
    {"s": "&#126;", "out": "~"},
    {"s": "&#127;", "out": ""},
    {"s": "&#128;", "out": "€"},
    {"s": "&#129;", "out": ""},
    {"s": "&#130;", "out": "‚"},
    {"s": "&#131;", "out": "ƒ"},
    {"s": "&#132;", "out": "„"},
    {"s": "&#133;", "out": "…"},
    {"s": "&#134;", "out": "†"},
    {"s": "&#135;", "out": "‡"},
    {"s": "&#136;", "out": "ˆ"},
    {"s": "&#137;", "out": "‰"},
    {"s": "&#138;", "out": "Š"},
    {"s": "&#139;", "out": "‹"},
    {"s": "&#140;", "out": "Œ"},
    {"s": "&#141;", "out": ""},
    {"s": "&#142;", "out": "Ž"},
    {"s": "&#143;", "out": ""},
    {"s": "&#144;", "out": ""},
    {"s": "&#145;", "out": "‘"},
    {"s": "&#146;", "out": "’"},
    {"s": "&#147;", "out": "“"},
    {"s": "&#148;", "out": "”"},
    {"s": "&#149;", "out": "•"},
    {"s": "&#150;", "out": "–"},
    {"s": "&#151;", "out": "—"},
    {"s": "&#152;", "out": "˜"},
    {"s": "&#153;", "out": "™"},
    {"s": "&#154;", "out": "š"},
    {"s": "&#155;", "out": "›"},
    {"s": "&#156;", "out": "œ"},
    {"s": "&#157;", "out": ""},
    {"s": "&#158;", "out": "ž"},
    {"s": "&#159;", "out": "Ÿ"},
    {"s": "&#8232;", "out": " "},
    {"s": "&#55295;", "out": "퟿"},
    {"s": "&#55296;", "out": "�"},
    {"s": "&#57344;", "out": ""},
    {"s": "&#64976;", "out": ""},
    {"s": "&#65534;", "out": ""},
    {"s": "&#65535;", "out": ""},
    {"s": "&#65536;", "out": "𐀀"},
    {"s": "&#131070;", "out": ""},
    {"s": "&#1114111;", "out": ""},
    {"s": "&#1114112;", "out": "�"},
    {"s": "&#99999999999;", "out": "�"},
    {"s": "&#x41;", "out": "A"},
    {"s": "&#X41;", "out": "A"},
    {"s": "&#65", "out": "A"},
    {"s": "&#xZ;", "out": "&#xZ;"},
    {"s": "&#;", "out": "&#;"},
    {"s": "&amp", "out": "&"},
    {"s": "&ampx", "out": "&x"},
    {"s": "&am&#1;p;", "out": "&amp;"},
    {"s": "&copy&#1;", "out": "©"},
    {"s": "&notit;", "out": "¬it;"},
    {"s": "&notin;", "out": "∉"},
    {"s": "&lt", "out": "<"},
    {"s": "&LT", "out": "<"},
    {"s": "&copy;&copy", "out": "©©"},
  ],
  "fuzz_strip_tags": [
    {"v": "</li><h3>h</h3>a&#1;&nbsp;a<&nbsp;<svg>s</svg><h3>h</h3>\n&mdash;<script>x</script><div class='a'>", "out": {"ok": "h\na a h\n—"}},
    {"v": "<h3>h</h3>&#x27;<p>ǅ<br/></div><div class='a'>&#1;мир</p></li>\n\n<h3>h</h3>&#1;ǅПривет  >", "out": {"ok": "h\n' ǅ\n мир\n h\nǅПривет >"}},
    {"v": "", "out": {"ok": ""}},
    {"v": "<script>x</script></li> 😀<script>x</script>word\n\nПриветa  </p><br/><svg>s</svg><svg>s</svg>  ﻿<br/></p><p>Բարև", "out": {"ok": "😀 word\nПриветa \n  ﻿\n Բարև"}},
    {"v": "</div><﻿😀<br/>", "out": {"ok": "<﻿😀"}},
    {"v": "&#1; \t<script>x</script>\n\t<p>😀<style>c</style>&amp;мир<svg>s</svg><p></div></li>>&nbsp;&#1;", "out": {"ok": "😀 &мир \n>"}},
    {"v": "a&#1;&amp;😀﻿<style>c</style>😀Բարև<p> \n</p>Բարև", "out": {"ok": "a&😀﻿ 😀Բարև \nԲարև"}},
    {"v": "<svg>s</svg><div class='a'>&mdash;Բարև", "out": {"ok": "—Բարև"}},
    {"v": "word<p>\t  ﻿<br/><br/><script>x</script>Բարևмир<p>  </li>", "out": {"ok": "word ﻿\n Բարևмир"}},
    {"v": "<&amp;﻿&nbsp;", "out": {"ok": "<&﻿"}},
    {"v": "&mdash;\nПриветмир&#1;&#x27;&#1;﻿<<script>x</script>😀</div><svg>s</svg><svg>s</svg><div class='a'>awordмирword", "out": {"ok": "—\nПриветмир'﻿ awordмирword"}},
    {"v": ">  ǅ&nbsp;<br/>&amp;Привет<<br/> ԲարևԲարև</p>", "out": {"ok": "> ǅ \n&Привет<\n ԲարևԲարև"}},
    {"v": " 😀", "out": {"ok": "😀"}},
    {"v": "мир</div><div class='a'>&nbsp;   ǅ&amp;<script>x</script> &amp;<h3>h</h3>\tǅ", "out": {"ok": "мир\n    ǅ&  & h\n ǅ"}},
    {"v": "&amp;<div class='a'></p>< \n<div class='a'></p><br/><<br/>\n\n\n&amp;<br/><br/><h3>h</h3> ", "out": {"ok": "& \n h"}},
    {"v": "<div class='a'>&amp;\t <script>x</script><<br/>😀</p>><p>﻿﻿<p><br/><script>x</script><script>x</script><style>c</style>word😀\t﻿</li>", "out": {"ok": "&   ﻿﻿ \n word😀 ﻿"}},
    {"v": "</li><script>x</script>ǅa</p>\n<script>x</script><</p>Привет<style>c</style>>>word", "out": {"ok": "ǅa\n >word"}},
    {"v": "", "out": {"ok": ""}},
    {"v": "\n&mdash;&#1;ǅ&#x27;\t<h3>h</h3>>мир\n\n", "out": {"ok": "—ǅ' h\n>мир"}},
    {"v": "word&#1;<b>b</b>&#1;Բարև﻿Привет\n\nԲարև&amp;&amp;> <div class='a'><br/> &#x27;<style>c</style><h3>h</h3>< ", "out": {"ok": "word b Բարև﻿Привет\nԲարև&&>  \n ' h\n<"}},
    {"v": "😀﻿ǅ>\n\n<h3>h</h3>", "out": {"ok": "😀﻿ǅ>\n h"}},
    {"v": "<br/><div class='a'> <div class='a'>  \n</p>&amp;", "out": {"ok": "&"}},
    {"v": "&#1;</p> мир&mdash;</div><style>c</style><h3>h</h3><svg>s</svg> <br/>&#1;&#1;<", "out": {"ok": "мир—\n h\n<"}},
    {"v": "&nbsp;<p><<div class='a'>&nbsp;Привет  ", "out": {"ok": "Привет"}},
    {"v": "ǅa&#x27;Привет<script>x</script>😀﻿&amp;<h3>h</h3></li>&#1;<p>﻿a\t</li>", "out": {"ok": "ǅa'Привет 😀﻿& h\n ﻿a"}},
    {"v": "Բարև<svg>s</svg><style>c</style>Բարևмир﻿<script>x</script>\n\n\nword", "out": {"ok": "Բարև Բարևмир﻿ \nword"}},
    {"v": "</p> a<script>x</script><div class='a'><h3>h</h3>\t😀 ></p>Բարև<br/><b>b</b><div class='a'>&nbsp;\t&amp;<&mdash;ǅǅ", "out": {"ok": "a h\n 😀 >\nԲարև\n b   &<—ǅǅ"}},
    {"v": "<h3>h</h3>><script>x</script>Привет<h3>h</h3>ǅ  &#x27;ǅaword\n﻿Բարև\n&mdash;ǅ >&#1;😀", "out": {"ok": "h\n> Привет h\nǅ 'ǅaword\n﻿Բարև\n—ǅ >😀"}},
    {"v": "<style>c</style>a<p>﻿</p><div class='a'>ǅ<style>c</style>><script>x</script>&#x27;<br/></li>😀 ", "out": {"ok": "a ﻿\n ǅ > '\n😀"}},
    {"v": "<>&amp;\t<b>b</b><ǅ", "out": {"ok": "<>& b <ǅ"}},
    {"v": "<svg>s</svg>&#1;😀</p>word&amp;</p><div class='a'>&#1;&mdash;", "out": {"ok": "😀\nword&\n —"}},
    {"v": "<p>  \n\n мир><svg>s</svg>", "out": {"ok": "мир>"}},
    {"v": "<style>c</style>aword&#1;ǅ<b>b</b></p>﻿😀ǅ&#x27;ԲարևԲարևǅԲարև", "out": {"ok": "awordǅ b \n﻿😀ǅ'ԲարևԲարևǅԲարև"}},
    {"v": "&amp;Привет &nbsp;\n\n\n\n&#1;Բարև&#1;<svg>s</svg>&amp;мир&amp;<script>x</script>word﻿<svg>s</svg>", "out": {"ok": "&Привет  \nԲարև &мир& word﻿"}},
    {"v": "😀&amp;&#1;</p><svg>s</svg>&#1;  <style>c</style>a\ta", "out": {"ok": "😀&\n    a a"}},
    {"v": "&#1;<br/><<svg>s</svg></p><div class='a'>a<&mdash;&#1;&nbsp;<style>c</style>Բարև&nbsp;&#x27;  <svg>s</svg></div>&amp;</li><br/>", "out": {"ok": "a<—  Բարև ' \n&"}},
    {"v": "<svg>s</svg>\n\n</li><b>b</b>a <b>b</b>Բարև <p><div class='a'>&#1;&nbsp;😀</li>  &#1;&#x27;<svg>s</svg>a<p>", "out": {"ok": "b a  b Բարև   😀\n  ' a"}},
    {"v": "<script>x</script>&#1;a\tword <style>c</style>&#x27;", "out": {"ok": "a word '"}},
    {"v": "\t <b>b</b>&nbsp;", "out": {"ok": "b"}},
    {"v": "Բարև&nbsp;<br/>\t\n<<svg>s</svg><p> </div>Привет ", "out": {"ok": "Բարև \nПривет"}},
    {"v": "\n\tԲարև&nbsp;<br/>﻿a>Բարև<style>c</style></p><style>c</style><svg>s</svg>мирword<h3>h</h3>a</div>", "out": {"ok": "Բարև \n﻿a>Բարև \n мирword h\na"}},
    {"v": "&#1;﻿<p><svg>s</svg>wordword \ta😀ǅ<svg>s</svg><h3>h</h3><br/><div class='a'>﻿&#x27;﻿<&#x27;></div><b>b</b>>", "out": {"ok": "﻿ wordword a😀ǅ h\n ﻿'﻿ \n b >"}},
    {"v": "  ǅ\n ǅ  <     </p><p>", "out": {"ok": "ǅ\n ǅ"}},
    {"v": "мир<div class='a'>&#x27;😀﻿</div>\n\n</div>\n\n<br/>Привет<b>b</b><wordмир<div class='a'>ǅ<svg>s</svg></li>&mdash;мир<style>c</style></div>", "out": {"ok": "мир '😀﻿\nПривет b ǅ \n—мир"}},
    {"v": "😀</li><style>c</style>Բարև</div> ǅ&mdash;<style>c</style> <h3>h</h3>&amp;😀</li>word😀 ǅ&amp;", "out": {"ok": "😀\n Բարև\n ǅ—   h\n&😀\nword😀 ǅ&"}},
    {"v": "&amp;мир<<style>c</style>a\na  ", "out": {"ok": "&мир< a\na"}},
    {"v": "&#1; мир&#1;мирa&#1;<div class='a'>", "out": {"ok": "мирмирa"}},
    {"v": "</div><p> word<b>b</b></p><div class='a'><svg>s</svg>Привет <br/><script>x</script>&#x27;мир << Բարև\t", "out": {"ok": "word b \n Привет \n 'мир << Բարև"}},
    {"v": ">&amp;<br/><style>c</style><h3>h</h3>Բարև<h3>h</h3><b>b</b>word﻿", "out": {"ok": ">&\n h\nԲարև h\n b word﻿"}},
    {"v": "&mdash; &mdash;\n\n  &nbsp;<b>b</b> <svg>s</svg></li>\n\n<script>x</script><script>x</script><b>b</b>></li>\n<p><br/>\nԲարև<script>x</script>\n>\n\n", "out": {"ok": "— —\n   b   \n b >\nԲարև \n>"}},
    {"v": "&mdash;Привет \n\n <style>c</style>\n\n<h3>h</h3> ", "out": {"ok": "—Привет \n h"}},
    {"v": "ǅ\n</li>\n\nПриветǅмир<script>x</script>  </p> ", "out": {"ok": "ǅ\nПриветǅмир"}},
    {"v": "﻿&#1; ﻿&mdash;&nbsp;&nbsp;<script>x</script></li>  </p>Приветǅ</div>&#x27;  </p><b>b</b>", "out": {"ok": "﻿ ﻿—   \nПриветǅ\n' \n b"}},
    {"v": "\n<script>x</script>", "out": {"ok": ""}},
    {"v": "<script>x</script> <svg>s</svg>\n\n<script>x</script></p>&mdash;<svg>s</svg><b>b</b>мир", "out": {"ok": "— b мир"}},
    {"v": "Привет>ǅ\t</li> \t\t&amp;>><br/><div class='a'>😀 <p>﻿<script>x</script></li></p>ǅ", "out": {"ok": "Привет>ǅ \n  &>>\n 😀  ﻿ \nǅ"}},
    {"v": "<p><style>c</style>😀😀&mdash;мир&#x27;﻿&#x27;\n\nԲարև", "out": {"ok": "😀😀—мир'﻿'\nԲարև"}},
    {"v": "<b>b</b>ǅ   </div><\n<style>c</style>\n&mdash;&nbsp;</div>", "out": {"ok": "b ǅ \n<\n—"}},
    {"v": "</li></p><<div class='a'>\n\n<svg>s</svg>&#1;&nbsp; Բարևмир<aПривет<h3>h</h3>&nbsp; &nbsp;\n<word>", "out": {"ok": "Բարևмир h"}},
    {"v": "<script>x</script><Привет</div>Բարև&amp;﻿ǅǅ", "out": {"ok": "<Привет\nԲարև&﻿ǅǅ"}},
    {"v": " </div>мир<p>< <h3>h</h3>мир😀&#x27;😀&#x27;\n\n&mdash;wordǅ&amp; ǅ</div>&mdash;&nbsp;<p>Բարև", "out": {"ok": "мир h\nмир😀'😀'\n—wordǅ& ǅ\n—  Բարև"}},
    {"v": "&amp;<script>x</script>  ", "out": {"ok": "&"}},
    {"v": "ǅ<svg>s</svg><</li><script>x</script>a\n</p>&#1;😀&#1;<script>x</script><h3>h</h3>Բարև<div class='a'>😀ǅ>&#x27;", "out": {"ok": "ǅ h\nԲարև 😀ǅ>'"}},
    {"v": "\n\n\n<br/>\n</li><br/> <br/>", "out": {"ok": ""}},
    {"v": "&amp;<svg>s</svg></li><style>c</style><h3>h</h3><p>﻿<мир  <style>c</style></li><p>Բարև&mdash;  ﻿\n\t", "out": {"ok": "& \n h\n ﻿ Բարև— ﻿"}},
    {"v": "<script>x</script>word&#1;&#1;﻿<style>c</style>\t\n <\t<h3>h</h3>﻿<script>x</script><svg>s</svg>&mdash;<svg>s</svg>", "out": {"ok": "word﻿ \n h\n﻿ —"}},
    {"v": "&nbsp;&nbsp;&#1;", "out": {"ok": ""}},
    {"v": "</li>", "out": {"ok": ""}},
    {"v": "<script>x</script><svg>s</svg>Привет<div class='a'>&#x27;<style>c</style><b>b</b>😀<br/>\t<b>b</b>a&amp;Բարև&mdash;﻿<\t", "out": {"ok": "Привет ' b 😀\n b a&Բարև—﻿<"}},
    {"v": "<p>\n\nмирǅ</p>word\t&#1;\t\n<h3>h</h3><svg>s</svg>", "out": {"ok": "мирǅ\nword \n h"}},
    {"v": "﻿Բարևa\t  <svg>s</svg>&#x27;word\nПривет aa&mdash;&#1;ǅ&#1;", "out": {"ok": "﻿Բարևa 'word\nПривет aa—ǅ"}},
    {"v": "</p>&#1;<script>x</script>&amp;мир<😀\t\t<script>x</script>  </li><style>c</style><h3>h</h3>&amp;мир<br/>", "out": {"ok": "&мир h\n&мир"}},
    {"v": "word&#x27;\t&mdash;<style>c</style><p>   мир &#x27;&nbsp;<br/></li><div class='a'>&nbsp;", "out": {"ok": "word' —  мир '"}},
    {"v": "&amp;\n﻿</p>&#x27;&#1;😀</li><div class='a'>&mdash;ǅ﻿<style>c</style>&nbsp;\tǅ&amp;wordмир\t</div><div class='a'>&mdash;", "out": {"ok": "&\n﻿\n'😀\n —ǅ﻿   ǅ&wordмир \n —"}},
    {"v": "<svg>s</svg>< 😀😀  ></li>😀<b>b</b><style>c</style><style>c</style>ǅ\tǅ", "out": {"ok": "😀 b ǅ ǅ"}},
    {"v": "<b>b</b>😀</p>\n\n</div>  <b>b</b>﻿\n\n\n<br/>мир<style>c</style><h3>h</h3>мирa", "out": {"ok": "b 😀\n b ﻿\nмир h\nмирa"}},
    {"v": "</div><<svg>s</svg>ǅмир\nмир<br/> 😀&#x27;", "out": {"ok": "< ǅмир\nмир\n 😀'"}},
    {"v": "😀<style>c</style><br/><svg>s</svg>ǅ&amp;<style>c</style>", "out": {"ok": "😀 \n ǅ&"}},
    {"v": "</li><p>  мир\n</p>\n\n&nbsp;<br/><h3>h</h3><h3>h</h3>ǅ&mdash; Привет<div class='a'>", "out": {"ok": "мир\n h\n h\nǅ— Привет"}},
    {"v": "</p></li>\n\n\n\n\n>&mdash;<Բարև", "out": {"ok": ">—<Բարև"}},
    {"v": "  </div>&#1;\n\n <", "out": {"ok": "<"}},
    {"v": "", "out": {"ok": ""}},
    {"v": "&#1;мир&#1;</div><svg>s</svg>", "out": {"ok": "мир"}},
    {"v": "\n\n 😀&amp;\t<h3>h</h3>😀<script>x</script>&#x27;", "out": {"ok": "😀& h\n😀 '"}},
    {"v": "\n<style>c</style>&#1; &nbsp;мирa", "out": {"ok": "мирa"}},
    {"v": "    ǅ<style>c</style>ǅПривет\n&nbsp;Привет &amp;<script>x</script></li><br/><h3>h</h3>ǅ<br/>ǅ<div class='a'><p>", "out": {"ok": "ǅ ǅПривет\n Привет & \n h\nǅ\nǅ"}},
    {"v": "  word<b>b</b><script>x</script>&#x27;  &#1;мир&nbsp; </p>&nbsp;&mdash;<div class='a'></li>﻿<p>></div>", "out": {"ok": "word b ' мир  \n — \n﻿ >"}},
    {"v": "<br/> \n\n<<div class='a'>", "out": {"ok": ""}},
    {"v": "  aǅ&nbsp;&#x27;<style>c</style><b>b</b>мир<h3>h</h3>wordмирword>Привет>word", "out": {"ok": "aǅ ' b мир h\nwordмирword>Привет>word"}},
    {"v": "&#1;", "out": {"ok": ""}},
    {"v": "</div><h3>h</h3>&nbsp;\n\n&mdash;</p>><b>b</b>a<h3>h</h3>word</p><br/><style>c</style>&nbsp;мир&mdash;</div>\n", "out": {"ok": "h\n—\n> b a h\nword\n  мир—"}},
    {"v": "<div class='a'>\n\nǅword><script>x</script>a&#x27;﻿wordмир&#x27;>", "out": {"ok": "ǅword> a'﻿wordмир'>"}},
    {"v": "</li></div>\n\n😀</li> Բարև<div class='a'>&amp;>&amp;&mdash;</li>ǅ<div class='a'><p>мир😀ǅ&mdash;<script>x</script>", "out": {"ok": "😀\n Բարև &>&—\nǅ мир😀ǅ—"}},
    {"v": "\n<<b>b</b><br/><div class='a'>Привет  word<style>c</style>мир😀</li><script>x</script>Привет \n\t", "out": {"ok": "b \n Привет word мир😀\n Привет"}},
    {"v": "Բարև<div class='a'>&#x27;</div>\t&nbsp;</li>Բարև﻿﻿</div>Բարև😀 мир&nbsp;&#x27;", "out": {"ok": "Բարև '\nԲարև﻿﻿\nԲարև😀 мир '"}},
    {"v": "ԲարևԲարև</li>\n<<h3>h</h3>>&nbsp;>Բարև﻿😀<br/></div>", "out": {"ok": "ԲարևԲարև\n h\n> >Բարև﻿😀"}},
    {"v": "   </p>ǅ&nbsp;wordaԲարև <svg>s</svg> </div>&mdash; &amp;мир<style>c</style></p>\n\n﻿", "out": {"ok": "ǅ wordaԲարև  \n— &мир \n﻿"}},
    {"v": "<script>x</script>﻿\n\nwordǅ</div>\nмир><div class='a'>&#1;&mdash;a", "out": {"ok": "﻿\nwordǅ\nмир> —a"}},
    {"v": "&amp;<div class='a'>Բարև\n😀<b>b</b><&amp;ǅword\n\n<h3>h</h3>﻿&mdash;Բարև <h3>h</h3>&amp;", "out": {"ok": "& Բարև\n😀 b h\n﻿—Բարև h\n&"}},
    {"v": "ǅ Привет<svg>s</svg>    Բարև&amp;<div class='a'></p><", "out": {"ok": "ǅ Привет   Բարև& \n<"}},
    {"v": "<p>\n<br/>Բարև <style>c</style> мирword<script>x</script><b>b</b><style>c</style>></div>>﻿\t", "out": {"ok": "Բարև   мирword b >\n>﻿"}},
    {"v": "> Привет&#x27;&#1;<&#x27; ", "out": {"ok": "> Привет'<'"}},
    {"v": "мирǅ<script>x</script>\t<b>b</b>&mdash;<word\n</p><style>c</style> <br/> </div>﻿>\n<", "out": {"ok": "мирǅ b — \n<"}},
    {"v": "\n\nword<br/></p><div class='a'> \n\n \nword&nbsp;<﻿\t </p>Բարև<br/></div>😀😀<br/> ", "out": {"ok": "word\nword <﻿  \nԲարև\n😀😀"}},
    {"v": "</li><h3>h</h3>", "out": {"ok": "h"}},
    {"v": "﻿<div class='a'>&amp;a \n> <</p>&mdash;&#1;", "out": {"ok": "﻿ &a \n> <\n—"}},
    {"v": "ПриветwordПриветмирǅ<p><p>", "out": {"ok": "ПриветwordПриветмирǅ"}},
    {"v": "><script>x</script>\tword <svg>s</svg></p>", "out": {"ok": "> word"}},
    {"v": "Բարև&#x27;&#1;&#x27;&#x27;\t>   ", "out": {"ok": "Բարև''' >"}},
    {"v": "   >мирмир \n\n&nbsp;a&amp;<br/><br/><svg>s</svg>", "out": {"ok": ">мирмир \n a&"}},
    {"v": "\n<style>c</style><h3>h</h3>a<<div class='a'>&#x27;😀<</div> wordawordword \n\n&nbsp;\tԲարև", "out": {"ok": "h\na '😀<\n wordawordword \n  Բարև"}},
    {"v": "&amp;😀&amp; &#x27;&amp;&#1;﻿  Привет&nbsp;<p><&amp;  😀word", "out": {"ok": "&😀& '&﻿ Привет  <& 😀word"}},
    {"v": "﻿&amp;</div>&#x27;<style>c</style><div class='a'>&#1;   <style>c</style>\t</p><&#x27; <br/>\n<h3>h</h3>", "out": {"ok": "﻿&\n'    \n h"}},
    {"v": "  Привет😀&mdash;﻿Բարև  &mdash;<h3>h</h3>&nbsp;<svg>s</svg>word><b>b</b><style>c</style>&mdash;\n\n</p> &mdash;  \n\n", "out": {"ok": "Привет😀—﻿Բարև — h\n  word> b —\n —"}},
    {"v": "<script>x</script><&#1; word</div>&mdash;", "out": {"ok": "< word\n—"}},
    {"v": "<p>\n", "out": {"ok": ""}},
    {"v": "<script>x</script><p>&nbsp;\t<&amp;&#1;😀<<div class='a'>😀 </div>Բարևword &#1;  мир<h3>h</h3>", "out": {"ok": "😀 \nԲարևword мир h"}},
    {"v": "</div>&nbsp;</p>&#x27;<style>c</style><br/>  </p>\n<br/>a</li><p>Բարև<br/> <p>", "out": {"ok": "' \na\n Բարև"}},
    {"v": "ǅwordмир>\n<svg>s</svg><😀word</p><p>&mdash;Привет\n\n﻿ a  <h3>h</h3> \n", "out": {"ok": "ǅwordмир>\n —Привет\n﻿ a   h"}},
    {"v": "<br/>\n\n<svg>s</svg>word\tԲարև&nbsp;Բարև", "out": {"ok": "word Բարև Բարև"}},
    {"v": "&amp;", "out": {"ok": "&"}},
    {"v": "\nԲարև&nbsp; <svg>s</svg>&mdash;&mdash;  &nbsp;<b>b</b></p><p>a</div>", "out": {"ok": "Բարև   ——    b \n a"}},
    {"v": "\n\nԲարև</p>", "out": {"ok": "Բարև"}},
    {"v": "\n\n<br/><svg>s</svg>\n\n<b>b</b>", "out": {"ok": "b"}},
    {"v": "Привет>😀&nbsp; <br/>﻿\n\n&nbsp; ǅ<p>&mdash;﻿</div>", "out": {"ok": "Привет>😀  \n﻿\n  ǅ —﻿"}},
    {"v": " <h3>h</h3><b>b</b>a<style>c</style><style>c</style>", "out": {"ok": "h\n b a"}},
    {"v": "</li><b>b</b></li>😀﻿aПривет﻿<div class='a'>a<div class='a'>ǅ<h3>h</h3><h3>h</h3>  <div class='a'></div>\n\n&mdash;</li>\tword\n\n", "out": {"ok": "b \n😀﻿aПривет﻿ a ǅ h\n h\n—\n word"}},
    {"v": "<</div>&amp;><style>c</style>", "out": {"ok": ""}},
    {"v": "&nbsp;&mdash;<style>c</style><svg>s</svg>awordword", "out": {"ok": "— awordword"}},
    {"v": "&nbsp;<div class='a'>", "out": {"ok": ""}},
    {"v": "\twordǅ </li>Բարև<p><b>b</b>&#1;> мир<br/><svg>s</svg><h3>h</h3>>мир<br/>></div><br/>&mdash;", "out": {"ok": "wordǅ \nԲարև b > мир\n h\n>мир\n>\n—"}},
    {"v": " &nbsp;<svg>s</svg>\t<div class='a'> Привет  <style>c</style>😀&nbsp;﻿</p></li>><br/><script>x</script>Բարև\n\n&#1;<b>b</b>﻿<p>\t\n\n", "out": {"ok": "Привет 😀 ﻿\n>\n Բարև\n b ﻿"}},
    {"v": " ԲարևԲարև&nbsp;&amp;&#x27;</li><div class='a'>&amp; <style>c</style>word  \n&#1;<p><br/>Բարև ", "out": {"ok": "ԲարևԲարև &'\n & word  \nԲարև"}},
    {"v": "😀&#1;&mdash;<br/> <b>b</b> 😀 ", "out": {"ok": "😀—\n b  😀"}},
    {"v": "&amp;a<style>c</style><svg>s</svg> a😀мир><style>c</style>  <style>c</style>  <script>x</script>", "out": {"ok": "&a  a😀мир>"}},
    {"v": "</li>Привет<﻿&#1;😀Привет<h3>h</h3><br/> 😀\t  <h3>h</h3>   <p>мир<p>😀 ", "out": {"ok": "Привет h\n 😀 h\n мир 😀"}},
    {"v": "word﻿😀 ", "out": {"ok": "word﻿😀"}},
    {"v": "<svg>s</svg><svg>s</svg><svg>s</svg></li>Բարև<script>x</script> </p> </p>", "out": {"ok": "Բարև"}},
    {"v": " </p>&mdash;<<br/> &#x27;</li>a\n\n<</div>Привет</p><b>b</b>Привет<style>c</style></div><br/></li>Բարև", "out": {"ok": "— b Привет \nԲարև"}},
    {"v": "Բարև> &mdash;a<svg>s</svg><script>x</script><p>&#x27;word<<style>c</style><b>b</b></li>&mdash;", "out": {"ok": "Բարև> —a 'word b \n—"}},
    {"v": "", "out": {"ok": ""}},
    {"v": " </p><svg>s</svg> 😀<style>c</style><svg>s</svg>\na<style>c</style><br/>", "out": {"ok": "😀 \na"}},
    {"v": "мир&amp;<script>x</script>aa\n   мирмир😀</li></div>Բարև<h3>h</h3>&#x27;<svg>s</svg></li>", "out": {"ok": "мир& aa\n  мирмир😀\nԲարև h\n'"}},
    {"v": "<svg>s</svg>a&mdash;&mdash;", "out": {"ok": "a——"}},
    {"v": "ǅ&nbsp;😀<style>c</style>😀<p>Привет&mdash;<style>c</style>﻿&#x27;  ǅ</p><style>c</style>>\n", "out": {"ok": "ǅ 😀 😀 Привет— ﻿' ǅ\n >"}},
    {"v": "<div class='a'>﻿😀\n<script>x</script>Բարևword<style>c</style>😀\t>Բարև&amp;a<svg>s</svg>\n", "out": {"ok": "﻿😀\n Բարևword 😀 >Բարև&a"}},
    {"v": "wordПривет <script>x</script><b>b</b><﻿ ", "out": {"ok": "wordПривет  b <﻿"}},
    {"v": "<b>b</b>\t<h3>h</h3><style>c</style></div>\nǅ</div>&#x27;ǅ﻿\n\nПривет<svg>s</svg> <div class='a'>\n\n <", "out": {"ok": "b h\nǅ\n'ǅ﻿\nПривет   \n <"}},
    {"v": "ǅǅ><p> 😀<svg>s</svg>", "out": {"ok": "ǅǅ>  😀"}},
    {"v": "", "out": {"ok": ""}},
  ],
  "fuzz_short": [
    {"v": "</li><h3>h</h3>a&#1;&nbsp;a<&nbsp;<svg>s</svg><h3>h</h3>\n&mdash;<script>x</script><div class='a'>", "n": 30, "out": {"ok": "</li><h3>h</h3>a a<…"}},
    {"v": "<h3>h</h3>&#x27;<p>ǅ<br/></div><div class='a'>&#1;мир</p></li>\n\n<h3>h</h3>&#1;ǅПривет  >", "n": 30, "out": {"ok": "<h3>h</h3>'<p>ǅ<br/></div><di…"}},
    {"v": "", "n": 10, "out": {"ok": ""}},
    {"v": "<script>x</script></li> 😀<script>x</script>word\n\nПриветa  </p><br/><svg>s</svg><svg>s</svg>  ﻿<br/></p><p>Բարև", "n": 5, "out": {"ok": "<scr…"}},
    {"v": "</div><﻿😀<br/>", "n": 10, "out": {"ok": "</div><﻿…"}},
    {"v": "&#1; \t<script>x</script>\n\t<p>😀<style>c</style>&amp;мир<svg>s</svg><p></div></li>>&nbsp;&#1;", "n": 30, "out": {"ok": "<script>x</script>…"}},
    {"v": "a&#1;&amp;😀﻿<style>c</style>😀Բարև<p> \n</p>Բարև", "n": 30, "out": {"ok": "a&😀﻿<style>c</style>…"}},
    {"v": "<svg>s</svg><div class='a'>&mdash;Բարև", "n": 10, "out": {"ok": "<svg>s</s…"}},
    {"v": "word<p>\t  ﻿<br/><br/><script>x</script>Բարևмир<p>  </li>", "n": 10, "out": {"ok": "word<p>…"}},
    {"v": "<&amp;﻿&nbsp;", "n": 5, "out": {"ok": "<&﻿"}},
    {"v": "&mdash;\nПриветмир&#1;&#x27;&#1;﻿<<script>x</script>😀</div><svg>s</svg><svg>s</svg><div class='a'>awordмирword", "n": 30, "out": {"ok": "—…"}},
    {"v": ">  ǅ&nbsp;<br/>&amp;Привет<<br/> ԲարևԲարև</p>", "n": 30, "out": {"ok": "> ǅ <br/>&Привет<<br/>…"}},
    {"v": " 😀", "n": 5, "out": {"ok": "😀"}},
    {"v": "мир</div><div class='a'>&nbsp;   ǅ&amp;<script>x</script> &amp;<h3>h</h3>\tǅ", "n": 10, "out": {"ok": "мир</div>…"}},
    {"v": "&amp;<div class='a'></p>< \n<div class='a'></p><br/><<br/>\n\n\n&amp;<br/><br/><h3>h</h3> ", "n": 5, "out": {"ok": "&<di…"}},
    {"v": "<div class='a'>&amp;\t <script>x</script><<br/>😀</p>><p>﻿﻿<p><br/><script>x</script><script>x</script><style>c</style>word😀\t﻿</li>", "n": 10, "out": {"ok": "<div…"}},
    {"v": "</li><script>x</script>ǅa</p>\n<script>x</script><</p>Привет<style>c</style>>>word", "n": 5, "out": {"ok": "</li…"}},
    {"v": "", "n": 30, "out": {"ok": ""}},
    {"v": "\n&mdash;&#1;ǅ&#x27;\t<h3>h</h3>>мир\n\n", "n": 10, "out": {"ok": "—ǅ'…"}},
    {"v": "word&#1;<b>b</b>&#1;Բարև﻿Привет\n\nԲարև&amp;&amp;> <div class='a'><br/> &#x27;<style>c</style><h3>h</h3>< ", "n": 5, "out": {"ok": "word…"}},
    {"v": "😀﻿ǅ>\n\n<h3>h</h3>", "n": 5, "out": {"ok": "😀﻿ǅ>…"}},
    {"v": "<br/><div class='a'> <div class='a'>  \n</p>&amp;", "n": 5, "out": {"ok": "<br/…"}},
    {"v": "&#1;</p> мир&mdash;</div><style>c</style><h3>h</h3><svg>s</svg> <br/>&#1;&#1;<", "n": 10, "out": {"ok": "</p>…"}},
    {"v": "&nbsp;<p><<div class='a'>&nbsp;Привет  ", "n": 30, "out": {"ok": "<p><<div class='a'> Привет"}},
    {"v": "ǅa&#x27;Привет<script>x</script>😀﻿&amp;<h3>h</h3></li>&#1;<p>﻿a\t</li>", "n": 10, "out": {"ok": "ǅa'…"}},
    {"v": "Բարև<svg>s</svg><style>c</style>Բարևмир﻿<script>x</script>\n\n\nword", "n": 10, "out": {"ok": "Բարև<svg>…"}},
    {"v": "</p> a<script>x</script><div class='a'><h3>h</h3>\t😀 ></p>Բարև<br/><b>b</b><div class='a'>&nbsp;\t&amp;<&mdash;ǅǅ", "n": 30, "out": {"ok": "</p> a<script>x</script><div…"}},
    {"v": "<h3>h</h3>><script>x</script>Привет<h3>h</h3>ǅ  &#x27;ǅaword\n﻿Բարև\n&mdash;ǅ >&#1;😀", "n": 10, "out": {"ok": "<h3>h</h3…"}},
    {"v": "<style>c</style>a<p>﻿</p><div class='a'>ǅ<style>c</style>><script>x</script>&#x27;<br/></li>😀 ", "n": 10, "out": {"ok": "<style>c<…"}},
    {"v": "<>&amp;\t<b>b</b><ǅ", "n": 5, "out": {"ok": "<>&…"}},
    {"v": "<svg>s</svg>&#1;😀</p>word&amp;</p><div class='a'>&#1;&mdash;", "n": 10, "out": {"ok": "<svg>s</s…"}},
    {"v": "<p>  \n\n мир><svg>s</svg>", "n": 30, "out": {"ok": "<p> мир><svg>s</svg>"}},
    {"v": "<style>c</style>aword&#1;ǅ<b>b</b></p>﻿😀ǅ&#x27;ԲարևԲարևǅԲարև", "n": 30, "out": {"ok": "<style>c</style>awordǅ<b>b</b…"}},
    {"v": "&amp;Привет &nbsp;\n\n\n\n&#1;Բարև&#1;<svg>s</svg>&amp;мир&amp;<script>x</script>word﻿<svg>s</svg>", "n": 5, "out": {"ok": "&При…"}},
    {"v": "😀&amp;&#1;</p><svg>s</svg>&#1;  <style>c</style>a\ta", "n": 5, "out": {"ok": "😀&…"}},
    {"v": "&#1;<br/><<svg>s</svg></p><div class='a'>a<&mdash;&#1;&nbsp;<style>c</style>Բարև&nbsp;&#x27;  <svg>s</svg></div>&amp;</li><br/>", "n": 10, "out": {"ok": "<br/><<sv…"}},
    {"v": "<svg>s</svg>\n\n</li><b>b</b>a <b>b</b>Բարև <p><div class='a'>&#1;&nbsp;😀</li>  &#1;&#x27;<svg>s</svg>a<p>", "n": 5, "out": {"ok": "<svg…"}},
    {"v": "<script>x</script>&#1;a\tword <style>c</style>&#x27;", "n": 10, "out": {"ok": "<script>x…"}},
    {"v": "\t <b>b</b>&nbsp;", "n": 10, "out": {"ok": "<b>b</b>"}},
    {"v": "Բարև&nbsp;<br/>\t\n<<svg>s</svg><p> </div>Привет ", "n": 5, "out": {"ok": "Բարև…"}},
    {"v": "\n\tԲարև&nbsp;<br/>﻿a>Բարև<style>c</style></p><style>c</style><svg>s</svg>мирword<h3>h</h3>a</div>", "n": 10, "out": {"ok": "Բարև…"}},
    {"v": "&#1;﻿<p><svg>s</svg>wordword \ta😀ǅ<svg>s</svg><h3>h</h3><br/><div class='a'>﻿&#x27;﻿<&#x27;></div><b>b</b>>", "n": 5, "out": {"ok": "﻿<p>…"}},
    {"v": "  ǅ\n ǅ  <     </p><p>", "n": 5, "out": {"ok": "ǅ ǅ…"}},
    {"v": "мир<div class='a'>&#x27;😀﻿</div>\n\n</div>\n\n<br/>Привет<b>b</b><wordмир<div class='a'>ǅ<svg>s</svg></li>&mdash;мир<style>c</style></div>", "n": 10, "out": {"ok": "мир<div…"}},
    {"v": "😀</li><style>c</style>Բարև</div> ǅ&mdash;<style>c</style> <h3>h</h3>&amp;😀</li>word😀 ǅ&amp;", "n": 30, "out": {"ok": "😀</li><style>c</style>Բարև</d…"}},
    {"v": "&amp;мир<<style>c</style>a\na  ", "n": 10, "out": {"ok": "&мир<<sty…"}},
    {"v": "&#1; мир&#1;мирa&#1;<div class='a'>", "n": 5, "out": {"ok": "мирм…"}},
    {"v": "</div><p> word<b>b</b></p><div class='a'><svg>s</svg>Привет <br/><script>x</script>&#x27;мир << Բարև\t", "n": 10, "out": {"ok": "</div><p>…"}},
    {"v": ">&amp;<br/><style>c</style><h3>h</h3>Բարև<h3>h</h3><b>b</b>word﻿", "n": 5, "out": {"ok": ">&<b…"}},
    {"v": "&mdash; &mdash;\n\n  &nbsp;<b>b</b> <svg>s</svg></li>\n\n<script>x</script><script>x</script><b>b</b>></li>\n<p><br/>\nԲարև<script>x</script>\n>\n\n", "n": 10, "out": {"ok": "— —…"}},
    {"v": "&mdash;Привет \n\n <style>c</style>\n\n<h3>h</h3> ", "n": 30, "out": {"ok": "—Привет <style>c</style>…"}},
    {"v": "ǅ\n</li>\n\nПриветǅмир<script>x</script>  </p> ", "n": 5, "out": {"ok": "ǅ…"}},
    {"v": "﻿&#1; ﻿&mdash;&nbsp;&nbsp;<script>x</script></li>  </p>Приветǅ</div>&#x27;  </p><b>b</b>", "n": 30, "out": {"ok": "﻿ ﻿— <script>x</script></li>…"}},
    {"v": "\n<script>x</script>", "n": 5, "out": {"ok": "<scr…"}},
    {"v": "<script>x</script> <svg>s</svg>\n\n<script>x</script></p>&mdash;<svg>s</svg><b>b</b>мир", "n": 10, "out": {"ok": "<script>x…"}},
    {"v": "Привет>ǅ\t</li> \t\t&amp;>><br/><div class='a'>😀 <p>﻿<script>x</script></li></p>ǅ", "n": 30, "out": {"ok": "Привет>ǅ </li> &>><br/><div…"}},
    {"v": "<p><style>c</style>😀😀&mdash;мир&#x27;﻿&#x27;\n\nԲարև", "n": 30, "out": {"ok": "<p><style>c</style>😀😀—мир'﻿'…"}},
    {"v": "<b>b</b>ǅ   </div><\n<style>c</style>\n&mdash;&nbsp;</div>", "n": 5, "out": {"ok": "<b>b…"}},
    {"v": "</li></p><<div class='a'>\n\n<svg>s</svg>&#1;&nbsp; Բարևмир<aПривет<h3>h</h3>&nbsp; &nbsp;\n<word>", "n": 30, "out": {"ok": "</li></p><<div class='a'>…"}},
    {"v": "<script>x</script><Привет</div>Բարև&amp;﻿ǅǅ", "n": 30, "out": {"ok": "<script>x</script><Привет…"}},
    {"v": " </div>мир<p>< <h3>h</h3>мир😀&#x27;😀&#x27;\n\n&mdash;wordǅ&amp; ǅ</div>&mdash;&nbsp;<p>Բարև", "n": 5, "out": {"ok": "</di…"}},
    {"v": "&amp;<script>x</script>  ", "n": 30, "out": {"ok": "&<script>x</script>"}},
    {"v": "ǅ<svg>s</svg><</li><script>x</script>a\n</p>&#1;😀&#1;<script>x</script><h3>h</h3>Բարև<div class='a'>😀ǅ>&#x27;", "n": 30, "out": {"ok": "ǅ<svg>s</svg><</li><script>x<…"}},
    {"v": "\n\n\n<br/>\n</li><br/> <br/>", "n": 5, "out": {"ok": "<br/…"}},
    {"v": "&amp;<svg>s</svg></li><style>c</style><h3>h</h3><p>﻿<мир  <style>c</style></li><p>Բարև&mdash;  ﻿\n\t", "n": 30, "out": {"ok": "&<svg>s</svg>…"}},
    {"v": "<script>x</script>word&#1;&#1;﻿<style>c</style>\t\n <\t<h3>h</h3>﻿<script>x</script><svg>s</svg>&mdash;<svg>s</svg>", "n": 10, "out": {"ok": "<script>x…"}},
    {"v": "&nbsp;&nbsp;&#1;", "n": 10, "out": {"ok": ""}},
    {"v": "</li>", "n": 10, "out": {"ok": "</li>"}},
    {"v": "<script>x</script><svg>s</svg>Привет<div class='a'>&#x27;<style>c</style><b>b</b>😀<br/>\t<b>b</b>a&amp;Բարև&mdash;﻿<\t", "n": 30, "out": {"ok": "<script>x</script><svg>s</svg…"}},
    {"v": "<p>\n\nмирǅ</p>word\t&#1;\t\n<h3>h</h3><svg>s</svg>", "n": 30, "out": {"ok": "<p> мирǅ</p>word…"}},
    {"v": "﻿Բարևa\t  <svg>s</svg>&#x27;word\nПривет aa&mdash;&#1;ǅ&#1;", "n": 5, "out": {"ok": "﻿Բար…"}},
    {"v": "</p>&#1;<script>x</script>&amp;мир<😀\t\t<script>x</script>  </li><style>c</style><h3>h</h3>&amp;мир<br/>", "n": 5, "out": {"ok": "</p>…"}},
    {"v": "word&#x27;\t&mdash;<style>c</style><p>   мир &#x27;&nbsp;<br/></li><div class='a'>&nbsp;", "n": 5, "out": {"ok": "word…"}},
    {"v": "&amp;\n﻿</p>&#x27;&#1;😀</li><div class='a'>&mdash;ǅ﻿<style>c</style>&nbsp;\tǅ&amp;wordмир\t</div><div class='a'>&mdash;", "n": 10, "out": {"ok": "&…"}},
    {"v": "<svg>s</svg>< 😀😀  ></li>😀<b>b</b><style>c</style><style>c</style>ǅ\tǅ", "n": 30, "out": {"ok": "<svg>s</svg>< 😀😀…"}},
    {"v": "<b>b</b>😀</p>\n\n</div>  <b>b</b>﻿\n\n\n<br/>мир<style>c</style><h3>h</h3>мирa", "n": 5, "out": {"ok": "<b>b…"}},
    {"v": "</div><<svg>s</svg>ǅмир\nмир<br/> 😀&#x27;", "n": 10, "out": {"ok": "</div><<s…"}},
    {"v": "😀<style>c</style><br/><svg>s</svg>ǅ&amp;<style>c</style>", "n": 10, "out": {"ok": "😀<style>c…"}},
    {"v": "</li><p>  мир\n</p>\n\n&nbsp;<br/><h3>h</h3><h3>h</h3>ǅ&mdash; Привет<div class='a'>", "n": 30, "out": {"ok": "</li><p> мир </p>…"}},
    {"v": "</p></li>\n\n\n\n\n>&mdash;<Բարև", "n": 10, "out": {"ok": "</p></li>…"}},
    {"v": "  </div>&#1;\n\n <", "n": 5, "out": {"ok": "</di…"}},
    {"v": "", "n": 10, "out": {"ok": ""}},
    {"v": "&#1;мир&#1;</div><svg>s</svg>", "n": 10, "out": {"ok": "мир</div>…"}},
    {"v": "\n\n 😀&amp;\t<h3>h</h3>😀<script>x</script>&#x27;", "n": 30, "out": {"ok": "😀&…"}},
    {"v": "\n<style>c</style>&#1; &nbsp;мирa", "n": 30, "out": {"ok": "<style>c</style> мирa"}},
    {"v": "    ǅ<style>c</style>ǅПривет\n&nbsp;Привет &amp;<script>x</script></li><br/><h3>h</h3>ǅ<br/>ǅ<div class='a'><p>", "n": 5, "out": {"ok": "ǅ<st…"}},
    {"v": "  word<b>b</b><script>x</script>&#x27;  &#1;мир&nbsp; </p>&nbsp;&mdash;<div class='a'></li>﻿<p>></div>", "n": 5, "out": {"ok": "word…"}},
    {"v": "<br/> \n\n<<div class='a'>", "n": 10, "out": {"ok": "<br/>…"}},
    {"v": "  aǅ&nbsp;&#x27;<style>c</style><b>b</b>мир<h3>h</h3>wordмирword>Привет>word", "n": 30, "out": {"ok": "aǅ…"}},
    {"v": "&#1;", "n": 30, "out": {"ok": ""}},
    {"v": "</div><h3>h</h3>&nbsp;\n\n&mdash;</p>><b>b</b>a<h3>h</h3>word</p><br/><style>c</style>&nbsp;мир&mdash;</div>\n", "n": 30, "out": {"ok": "</div><h3>h</h3>…"}},
    {"v": "<div class='a'>\n\nǅword><script>x</script>a&#x27;﻿wordмир&#x27;>", "n": 5, "out": {"ok": "<div…"}},
    {"v": "</li></div>\n\n😀</li> Բարև<div class='a'>&amp;>&amp;&mdash;</li>ǅ<div class='a'><p>мир😀ǅ&mdash;<script>x</script>", "n": 30, "out": {"ok": "</li></div> 😀</li> Բարև<div…"}},
    {"v": "\n<<b>b</b><br/><div class='a'>Привет  word<style>c</style>мир😀</li><script>x</script>Привет \n\t", "n": 5, "out": {"ok": "<<b>…"}},
    {"v": "Բարև<div class='a'>&#x27;</div>\t&nbsp;</li>Բարև﻿﻿</div>Բարև😀 мир&nbsp;&#x27;", "n": 10, "out": {"ok": "Բարև<div…"}},
    {"v": "ԲարևԲարև</li>\n<<h3>h</h3>>&nbsp;>Բարև﻿😀<br/></div>", "n": 10, "out": {"ok": "Բարև…"}},
    {"v": "   </p>ǅ&nbsp;wordaԲարև <svg>s</svg> </div>&mdash; &amp;мир<style>c</style></p>\n\n﻿", "n": 30, "out": {"ok": "</p>ǅ worda Բարև…"}},
    {"v": "<script>x</script>﻿\n\nwordǅ</div>\nмир><div class='a'>&#1;&mdash;a", "n": 30, "out": {"ok": "<script>x</script>﻿…"}},
    {"v": "&amp;<div class='a'>Բարև\n😀<b>b</b><&amp;ǅword\n\n<h3>h</h3>﻿&mdash;Բարև <h3>h</h3>&amp;", "n": 30, "out": {"ok": "&<div class='a'>Բարև…"}},
    {"v": "ǅ Привет<svg>s</svg>    Բարև&amp;<div class='a'></p><", "n": 5, "out": {"ok": "ǅ…"}},
    {"v": "<p>\n<br/>Բարև <style>c</style> мирword<script>x</script><b>b</b><style>c</style>></div>>﻿\t", "n": 5, "out": {"ok": "<p>…"}},
    {"v": "> Привет&#x27;&#1;<&#x27; ", "n": 5, "out": {"ok": ">…"}},
    {"v": "мирǅ<script>x</script>\t<b>b</b>&mdash;<word\n</p><style>c</style> <br/> </div>﻿>\n<", "n": 10, "out": {"ok": "мирǅ<scri…"}},
    {"v": "\n\nword<br/></p><div class='a'> \n\n \nword&nbsp;<﻿\t </p>Բարև<br/></div>😀😀<br/> ", "n": 10, "out": {"ok": "word<br/>…"}},
    {"v": "</li><h3>h</h3>", "n": 30, "out": {"ok": "</li><h3>h</h3>"}},
    {"v": "﻿<div class='a'>&amp;a \n> <</p>&mdash;&#1;", "n": 5, "out": {"ok": "﻿<di…"}},
    {"v": "ПриветwordПриветмирǅ<p><p>", "n": 5, "out": {"ok": "Прив…"}},
    {"v": "><script>x</script>\tword <svg>s</svg></p>", "n": 5, "out": {"ok": "><sc…"}},
    {"v": "Բարև&#x27;&#1;&#x27;&#x27;\t>   ", "n": 10, "out": {"ok": "Բարև ''' >"}},
    {"v": "   >мирмир \n\n&nbsp;a&amp;<br/><br/><svg>s</svg>", "n": 10, "out": {"ok": ">мирмир…"}},
    {"v": "\n<style>c</style><h3>h</h3>a<<div class='a'>&#x27;😀<</div> wordawordword \n\n&nbsp;\tԲարև", "n": 10, "out": {"ok": "<style>c<…"}},
    {"v": "&amp;😀&amp; &#x27;&amp;&#1;﻿  Привет&nbsp;<p><&amp;  😀word", "n": 5, "out": {"ok": "&😀&…"}},
    {"v": "﻿&amp;</div>&#x27;<style>c</style><div class='a'>&#1;   <style>c</style>\t</p><&#x27; <br/>\n<h3>h</h3>", "n": 10, "out": {"ok": "﻿&</div>'…"}},
    {"v": "  Привет😀&mdash;﻿Բարև  &mdash;<h3>h</h3>&nbsp;<svg>s</svg>word><b>b</b><style>c</style>&mdash;\n\n</p> &mdash;  \n\n", "n": 10, "out": {"ok": "Привет…"}},
    {"v": "<script>x</script><&#1; word</div>&mdash;", "n": 5, "out": {"ok": "<scr…"}},
    {"v": "<p>\n", "n": 30, "out": {"ok": "<p>"}},
    {"v": "<script>x</script><p>&nbsp;\t<&amp;&#1;😀<<div class='a'>😀 </div>Բարևword &#1;  мир<h3>h</h3>", "n": 30, "out": {"ok": "<script>x</script><p>…"}},
    {"v": "</div>&nbsp;</p>&#x27;<style>c</style><br/>  </p>\n<br/>a</li><p>Բարև<br/> <p>", "n": 10, "out": {"ok": "</div>…"}},
    {"v": "ǅwordмир>\n<svg>s</svg><😀word</p><p>&mdash;Привет\n\n﻿ a  <h3>h</h3> \n", "n": 10, "out": {"ok": "ǅwordмир>…"}},
    {"v": "<br/>\n\n<svg>s</svg>word\tԲարև&nbsp;Բարև", "n": 10, "out": {"ok": "<br/>…"}},
    {"v": "&amp;", "n": 30, "out": {"ok": "&"}},
    {"v": "\nԲարև&nbsp; <svg>s</svg>&mdash;&mdash;  &nbsp;<b>b</b></p><p>a</div>", "n": 10, "out": {"ok": "Բարև…"}},
    {"v": "\n\nԲարև</p>", "n": 30, "out": {"ok": "Բարև</p>"}},
    {"v": "\n\n<br/><svg>s</svg>\n\n<b>b</b>", "n": 10, "out": {"ok": "<br/><svg…"}},
    {"v": "Привет>😀&nbsp; <br/>﻿\n\n&nbsp; ǅ<p>&mdash;﻿</div>", "n": 5, "out": {"ok": "Прив…"}},
    {"v": " <h3>h</h3><b>b</b>a<style>c</style><style>c</style>", "n": 30, "out": {"ok": "<h3>h</h3><b>b</b>a<style>c</…"}},
    {"v": "</li><b>b</b></li>😀﻿aПривет﻿<div class='a'>a<div class='a'>ǅ<h3>h</h3><h3>h</h3>  <div class='a'></div>\n\n&mdash;</li>\tword\n\n", "n": 30, "out": {"ok": "</li><b>b</b></li>😀﻿aПривет﻿<…"}},
    {"v": "<</div>&amp;><style>c</style>", "n": 5, "out": {"ok": "<…"}},
    {"v": "&nbsp;&mdash;<style>c</style><svg>s</svg>awordword", "n": 30, "out": {"ok": "—<style>c</style><svg>s</svg>…"}},
    {"v": "&nbsp;<div class='a'>", "n": 10, "out": {"ok": "<div…"}},
    {"v": "\twordǅ </li>Բարև<p><b>b</b>&#1;> мир<br/><svg>s</svg><h3>h</h3>>мир<br/>></div><br/>&mdash;", "n": 5, "out": {"ok": "word…"}},
    {"v": " &nbsp;<svg>s</svg>\t<div class='a'> Привет  <style>c</style>😀&nbsp;﻿</p></li>><br/><script>x</script>Բարև\n\n&#1;<b>b</b>﻿<p>\t\n\n", "n": 5, "out": {"ok": "<svg…"}},
    {"v": " ԲարևԲարև&nbsp;&amp;&#x27;</li><div class='a'>&amp; <style>c</style>word  \n&#1;<p><br/>Բարև ", "n": 10, "out": {"ok": "ԲարևԲարև…"}},
    {"v": "😀&#1;&mdash;<br/> <b>b</b> 😀 ", "n": 5, "out": {"ok": "😀—<b…"}},
    {"v": "&amp;a<style>c</style><svg>s</svg> a😀мир><style>c</style>  <style>c</style>  <script>x</script>", "n": 30, "out": {"ok": "&a<style>c</style><svg>s</svg…"}},
    {"v": "</li>Привет<﻿&#1;😀Привет<h3>h</h3><br/> 😀\t  <h3>h</h3>   <p>мир<p>😀 ", "n": 10, "out": {"ok": "</li>Прив…"}},
    {"v": "word﻿😀 ", "n": 10, "out": {"ok": "word﻿😀"}},
    {"v": "<svg>s</svg><svg>s</svg><svg>s</svg></li>Բարև<script>x</script> </p> </p>", "n": 30, "out": {"ok": "<svg>s</svg><svg>s</svg><svg>…"}},
    {"v": " </p>&mdash;<<br/> &#x27;</li>a\n\n<</div>Привет</p><b>b</b>Привет<style>c</style></div><br/></li>Բարև", "n": 30, "out": {"ok": "</p>—<<br/> '</li>a…"}},
    {"v": "Բարև> &mdash;a<svg>s</svg><script>x</script><p>&#x27;word<<style>c</style><b>b</b></li>&mdash;", "n": 30, "out": {"ok": "Բարև> —a…"}},
    {"v": "", "n": 10, "out": {"ok": ""}},
    {"v": " </p><svg>s</svg> 😀<style>c</style><svg>s</svg>\na<style>c</style><br/>", "n": 10, "out": {"ok": "</p><svg>…"}},
    {"v": "мир&amp;<script>x</script>aa\n   мирмир😀</li></div>Բարև<h3>h</h3>&#x27;<svg>s</svg></li>", "n": 30, "out": {"ok": "мир&<script>x</script>aa…"}},
    {"v": "<svg>s</svg>a&mdash;&mdash;", "n": 30, "out": {"ok": "<svg>s</svg>a——"}},
    {"v": "ǅ&nbsp;😀<style>c</style>😀<p>Привет&mdash;<style>c</style>﻿&#x27;  ǅ</p><style>c</style>>\n", "n": 10, "out": {"ok": "ǅ…"}},
    {"v": "<div class='a'>﻿😀\n<script>x</script>Բարևword<style>c</style>😀\t>Բարև&amp;a<svg>s</svg>\n", "n": 10, "out": {"ok": "<div…"}},
    {"v": "wordПривет <script>x</script><b>b</b><﻿ ", "n": 30, "out": {"ok": "wordПривет…"}},
    {"v": "<b>b</b>\t<h3>h</h3><style>c</style></div>\nǅ</div>&#x27;ǅ﻿\n\nПривет<svg>s</svg> <div class='a'>\n\n <", "n": 5, "out": {"ok": "<b>b…"}},
    {"v": "ǅǅ><p> 😀<svg>s</svg>", "n": 10, "out": {"ok": "ǅǅ><p>…"}},
    {"v": "", "n": 30, "out": {"ok": ""}},
  ],
  "pages": {"geoln": {"https://geoln.com/ru/armenia": "<a href=\"/ru/armenia/yerevan/arabkir-garden\">a</a><a href=\"/ru/armenia/yerevan\">c</a><a href=\"/ru/armenia/cheap-construction-homes\">skip</a><a href=\"/ru/armenia/gyumri\">city</a>", "https://geoln.com/ru/armenia?page=2": "<a href=\"/ru/armenia/yerevan/small-one\">a</a>", "https://geoln.com/ru/armenia/yerevan": "<a href=\"/ru/armenia/yerevan/arabkir-garden\">dup</a><a href=\"/ru/armenia/yerevan/no-body\">b</a>", "https://geoln.com/ru/armenia/yerevan-new-buildings-on-map": "<a href=\"/ru/armenia/yerevan-new-buildings-on-map\">self</a>", "https://geoln.com/ru/armenia/gyumri": "<a href=\"/ru/armenia/gyumri/gyumri-park\">g</a><a href=\"/ru/armenia/gyumri/Bad_Case\">no</a>", "https://geoln.com/ru/armenia/yerevan/arabkir-garden": "<!doctype html><html><head><title>ЖК Арабкир Гарден</title>\n<script type=\"application/ld+json\">{\"@context\":\"https://schema.org\",\"@type\":\"Event\",\"name\":\"Arabkir Garden\",\"location\":{\"@type\":\"Place\",\"name\":\"ЖК Арабкир Гарден\",\"address\":{\"@type\":\"PostalAddress\",\"streetAddress\":\"ул. Комитаса 12\"},\"geo\":{\"@type\":\"GeoCoordinates\",\"latitude\":\"40.2147\",\"longitude\":\"44.5052\"}},\"performer\":\"Силва Групп\",\"image\":\"/uploads/building_photos/aa11bb.medium.jpg\"}</script>\n<script type=\"application/ld+json\">{\"@graph\":[{\"@type\":\"FAQPage\",\"mainEntity\":[{\"@type\":\"Question\",\"name\":\"Сколько стоит квадратный метр?\",\"acceptedAnswer\":{\"text\":\"Цена от 1 185 $ за м2\"}},{\"@type\":\"Question\",\"name\":\"Сколько этажей в комплексе?\",\"acceptedAnswer\":{\"text\":\"В комплексе 12 этажей\"}},{\"name\":\"Другое\",\"acceptedAnswer\":null}]}]}</script>\n</head><body><header>menu</header>\n<div>Окончание постройки</div><div>4 квартал</div><div>2099</div>\n<div>Этажей</div><div>9</div>\n<div class=\"project-description\"><p>Современный жилой комплекс &mdash; &laquo;Арабкир&raquo;. <b>Закрытая</b> территория.</p></div>\n<h2>Рендеры</h2><img src=\"/uploads/building_photos/aa11bb.medium.jpg\"><img src=\"/uploads/building_photos/cc22dd.large.jpg\"><img src=\"/uploads/building_photos/cc22dd.medium.jpg\"><img src=\"/uploads/building_photos/ee33ff.medium.jpg\">\n</body></html>", "https://geoln.com/ru/armenia/yerevan/small-one": "<html><head><script type=\"application/ld+json\">{\"@type\":\"Event\",\"location\":{\"name\":\"Small\",\"geo\":{\"latitude\":50,\"longitude\":10}},\"performer\":\"X\"}</script></head><body><div>Окончание постройки</div><div>2001</div><div class=\"about-box\"><span>about <i>us</i></span></div></body></html>", "https://geoln.com/ru/armenia/yerevan/no-body": "<html><head><script type=\"application/ld+json\">{\"@type\":\"Event\",\"location\":{\"name\":\"No body\",\"address\":{\"streetAddress\":\"Str 1\"},\"geo\":{\"latitude\":\"40.1\",\"longitude\":\"44.1\"}},\"image\":\"https://cdn.geoln.com/a.medium.jpg\"}</script></head>Окончание постройки\n2050</html>", "https://geoln.com/ru/armenia/gyumri/gyumri-park": "<html><body><div>Окончание постройки</div><div>2099</div></body></html>"}, "cam": {"https://www.construction.am/apartments.php": "<a href=\"https://www.construction.am/apartments-in-new-developments/silver-residence/\">1</a><a href=\"https://www.construction.am/apartments-in-new-developments/garden-villas/\">2</a><a href=\"https://www.construction.am/apartments-in-new-developments/lonely/\">3</a><a href=\"https://www.construction.am/apartments-in-new-developments/empty/\">4</a><a href=\"https://www.construction.am/apartments-in-new-developments/silver-residence/\">dup</a>", "https://www.construction.am/apartments-in-new-developments/silver-residence/": "<html><body><ul class=\"breadcrumb\"><li class=\"active\"><h3 class=\"t\">Arabkir, 12 Komitas Ave., Yerevan, Silver Residence</h3></li></ul>\n<iframe src=\"https://www.google.com/maps/embed/v1/place?key=AIzaXYZ&q=40.1971,44.5144&zoom=15\"></iframe>\n<table><tr><td><i></i></td><td>Developer</td><td><a href=\"https://dev.example.am/\" class=\"d\">Dev &amp; Co</a></td></tr>\n<tr><td></td><td>Completion</td><td> 2025 / Completed </td></tr><tr><td></td><td>Floors Above Ground</td><td>12</td></tr>\n<tr><td></td><td>Functional Purpose</td><td>Residential, Commercial</td></tr></table>\n<span>Price: $1,250 per m&sup2;</span>\n<div class=\"panel-body fontsize-16 bold\"><p>Modern <b>complex</b> with parking &mdash; ready.</p></div>\n<img src=\"https://www.construction.am/images/apartmentimages/new/silver-residence/1.jpg?v=2\"><img src=\"https://www.construction.am/images/apartmentimages/new/silver-residence/1.jpg\"><img src=\"https://www.construction.am/images/apartmentimages/new/silver-residence/2_525x350.png\"><img src=\"https://www.construction.am/images/apartmentimages/new/other/3.jpg\">\n<iframe src=\"https://www.youtube.com/embed/AbC123_-xYz\"></iframe><a href=\"https://youtu.be/AbC123_-xYz\">v</a></body></html>", "https://www.construction.am/apartments-in-new-developments/garden-villas/": "<html><body><li class=\"active\"><h3>Nubarashen, Garden Villas</h3></li><table><tr><td>1</td><td>Developer</td><td>Plain Builder</td></tr><tr><td></td><td>Completion</td><td>2027</td></tr><tr><td></td><td>Functional Purpose</td><td>Office building</td></tr></table>\n<p>Price: 450,000 AMD per m2</p><p>Price: No information</p></body></html>", "https://www.construction.am/apartments-in-new-developments/lonely/": "<html><body><li class=\"active\"><h3>Lonely Title</h3></li><table><tr><td></td><td>Functional Purpose</td><td>Commercial/Residential</td></tr></table>Price: from 1,200 dollars</body></html>", "https://www.construction.am/apartments-in-new-developments/empty/": ""}, "etagi": {"https://yerevan.etagi.com/en-us/zastr/": "<html><script>x=[{\"newcomplex_id\": 123, \"nntr\": \"zhk-arabkir\", \"newcomplex_name\": \"ЖК Арабкир\", \"class\": \"newHouses\", \"builder\": \" Силва Групп \", \"meta\": {\"city\": \"Ереван\", \"district\": \"Арабкир\", \"street\": \"Комитаса 1\", \"newcomplex\": \"N\"}, \"min_deadline\": 8105, \"price_m2\": 1450, \"main_photo\": \"https://img.etagi/1.jpg\"},{\"newcomplex_id\": 99, \"class\": \"other\"},{\"newcomplex_id\": 7, \"class\": \"newHouses\", \"newcomplex_name\": \"\", \"meta\": {\"city\": \"Աբովյան\", \"newcomplex\": \"Fallback Name\"}, \"max_deadline\": \"8099\", \"price_m2\": null},{\"newcomplex_id\": 8, \"nntr\": \"\", \"class\": \"newHouses\", \"newcomplex_name\": \"Երևան X\", \"meta\": {\"city\": \"Երևան\"}, \"builder\": null, \"min_deadline\": 100, \"price_m2\": 0},{\"newcomplex_id\": 123, \"nntr\": \"zhk-arabkir\", \"newcomplex_name\": \"ЖК Арабкир v2\", \"class\": \"newHouses\", \"builder\": \" Силва Групп \", \"meta\": {\"city\": \"Ереван\", \"district\": \"Арабкир\", \"street\": \"Комитаса 1\", \"newcomplex\": \"N\"}, \"min_deadline\": 8105, \"price_m2\": 1450, \"main_photo\": \"https://img.etagi/1.jpg\"}]</script></html>", "https://yerevan.etagi.com/en-us/zastr/jk/zhk-arabkir-123/": "<html>...<script>window.__DATA__={\"newHouseGps\":[{\"la\":0,\"lo\":0,\"params\":[{\"floors\":7}]},{\"la\":40.2,\"lo\":44.5,\"params\":[{\"floors\":9},{\"floors\":null}]},{\"la\":40.3,\"lo\":44.6}],\"newHouse\":{\"id\":1,\"description\":\"Описание &mdash; ЖК\",\"phone\":\"+374 99 123456\",\"x\":{\"a\":[1]}},\"groupedNewcomplexMedia\":{\"photos\":[{\"fname\":\"https://img.etagi/2.jpg\"},{\"fname\":\"https://img.etagi/1.jpg\"},{\"nofname\":1}]}}</script></html>", "https://yerevan.etagi.com/en-us/zastr/jk/jk-7/": "", "https://yerevan.etagi.com/en-us/zastr/jk/jk-8/": "<x>\"newHouse\":{\"description\":\"d\",\"phone\":\"12\"}</x>"}, "dignisi": {"https://dignisi.am/en/projects/arabkir-hills": "<html><head><script type=\"application/ld+json\">{\"@type\": \"ApartmentComplex\", \"name\": \"Arabkir Hills\", \"geo\": {\"latitude\": 40.2, \"longitude\": 44.5}, \"address\": {\"addressLocality\": \"Yerevan\"}, \"description\": \"A &mdash; <b>fine</b> place\"}</script></head><body><nav><a href=\"/en/new-buildings\">All</a><span aria-hidden=\"true\">/</span><a href=\"/en/new-buildings/yerevan\" class=\"c\">Yerevan</a><span aria-hidden=\"true\">/</span><a href=\"/en/new-buildings/yerevan/arabkir\" class=\"c\">Arabkir</a><span aria-hidden=\"true\">/</span></nav><h1 class=\"t\">Arabkir Hills</h1> <p class=\"loc\">Komitas 12 &middot; Arabkir &middot; x</p><div><span><svg></svg> Under construction </span><span>from<!-- --> 1,450<!-- --> $</span><span>x</span></div><dl><dt>Handover</dt><dd>Q4 2027</dd><dt>Floors</dt> <dd><b>9</b></dd></dl><img class=\"a\" src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Arabkir Hills\"><img src=\"https://nkar.dignisi.am/p/2.jpg\" alt=\"other\"><img src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Arabkir Hills\"></body></html>", "https://dignisi.am/en/projects/ready-one": "<html><head><script type=\"application/ld+json\">{\"@type\": \"ApartmentComplex\", \"name\": \"Ready One\", \"geo\": {\"latitude\": 40.2, \"longitude\": 44.5}, \"address\": {\"addressLocality\": \"Yerevan\"}, \"description\": \"A &mdash; <b>fine</b> place\"}</script></head><body><nav><a href=\"/en/new-buildings\">All</a><span aria-hidden=\"true\">/</span><a href=\"/en/new-buildings/yerevan\" class=\"c\">Yerevan</a><span aria-hidden=\"true\">/</span><a href=\"/en/new-buildings/yerevan/arabkir\" class=\"c\">Arabkir</a><span aria-hidden=\"true\">/</span></nav><h1 class=\"t\">Ready One</h1> <p class=\"loc\">Komitas 12 &middot; Arabkir &middot; x</p><div><span><svg></svg> Handed over </span><span>from 650,000 ֏</span></div><dl><dt>Handover</dt><dd>Q4 2027</dd><dt>Floors</dt> <dd><b>9</b></dd></dl><img class=\"a\" src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Ready One\"><img src=\"https://nkar.dignisi.am/p/2.jpg\" alt=\"other\"><img src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Arabkir Hills\"></body></html>", "https://dignisi.am/en/projects/planned": "<html><head><script type=\"application/ld+json\">{\"@type\": \"ApartmentComplex\", \"name\": \"Planned\", \"geo\": {\"latitude\": 40.2, \"longitude\": 44.5}, \"address\": {\"addressLocality\": \"Yerevan\"}, \"description\": \"A &mdash; <b>fine</b> place\"}</script></head><body><div><span><svg></svg> Planned </span><span>from 90 €</span></div><dl><dt>Handover</dt><dd>Q4 2027</dd><dt>Floors</dt> <dd><b>9</b></dd></dl><img class=\"a\" src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Planned\"><img src=\"https://nkar.dignisi.am/p/2.jpg\" alt=\"other\"><img src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Arabkir Hills\"></body></html>", "https://dignisi.am/en/projects/dubai-tower": "<html><head></head><body>Dubai Marina tower</body></html>", "https://dignisi.am/en/projects/dubai-yer": "<html><body>Dubai <a href=\"/en/new-buildings/yerevan/x\">x</a></body></html>", "https://dignisi.am/en/projects/empty": "", "https://dignisi.am/en/projects/nold": "<html><head></head><body><nav><a href=\"/en/new-buildings\">All</a><span aria-hidden=\"true\">/</span><a href=\"/en/new-buildings/yerevan\" class=\"c\">Yerevan</a><span aria-hidden=\"true\">/</span><a href=\"/en/new-buildings/yerevan/arabkir\" class=\"c\">Arabkir</a><span aria-hidden=\"true\">/</span></nav><h1 class=\"t\">Arabkir Hills</h1> <p class=\"loc\">Komitas 12 &middot; Arabkir &middot; x</p><div><span><svg></svg> Under construction </span><span>from<!-- --> 1,450<!-- --> $</span><span>x</span></div><dl><dt>Handover</dt><dd>Q4 2027</dd><dt>Floors</dt> <dd><b>9</b></dd></dl><img class=\"a\" src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Arabkir Hills\"><img src=\"https://nkar.dignisi.am/p/2.jpg\" alt=\"other\"><img src=\"https://nkar.dignisi.am/p/1.jpg\" alt=\"Arabkir Hills\"></body></html>", "https://dignisi.am/sitemap.xml": "<sitemapindex><sitemap> <loc>https://dignisi.am/sitemap-projects.xml</loc></sitemap><sitemap><loc>https://dignisi.am/sitemap-empty.xml</loc></sitemap></sitemapindex>", "https://dignisi.am/sitemap-projects.xml": "<urlset><url><loc>https://dignisi.am/en/projects/arabkir-hills</loc></url><url><loc>https://dignisi.am/en/projects/ready-one</loc></url><url><loc>https://dignisi.am/en/projects/planned</loc></url><url><loc>https://dignisi.am/en/projects/dubai-tower</loc></url><url><loc>https://dignisi.am/en/projects/dubai-yer</loc></url><url><loc>https://dignisi.am/en/projects/empty</loc></url><url><loc>https://dignisi.am/en/projects/nold</loc></url><url><loc>https://dignisi.am/ru/projects/russian</loc></url><url><loc>https://dignisi.am/en/projects/arabkir-hills</loc></url></urlset>"}, "acbox": {"https://ac-box.com/novostroyki": "<a href=\"https://ac-box.com/novostroyki/alpha\">a</a> <a href=\"https://ac-box.com/novostroyki/beta\">b</a> <a href=\"https://ac-box.com/novostroyki/gorod/yerevan\">c</a> <a href=\"https://ac-box.com/novostroyki/alpha\">dup</a> <a href=\"https://ac-box.com/novostroyki/gamma\">g</a>", "https://ac-box.com/novostroyki/alpha": "<html><script>initialBuilding: JSON.parse('{\\u0022slug\\u0022: \\u0022alpha\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/alpha\\u0022, \\u0022title\\u0022: \\u0022Alpha\\u0022, \\u0022developer\\u0022: \\u0022\\u0414\\u0435\\u0432 alpha\\u0022, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-alpha.am\\u0022, \\u0022city\\u0022: \\u0022\\u0415\\u0440\\u0435\\u0432\\u0430\\u043d\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022https:\\/\\/yandex.ru\\/map-widget\\/v1\\/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15\\u0022, \\u0022price\\u0022: \\u0022\\u043e\\u0442 \\u058f 450 000 \\/ \\u043c\\u00b2\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022https:\\/\\/wa.me\\/37499123456?text=hi\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022https:\\/\\/t.me\\/dev\\u0022, \\u0022gallery\\u0022: [\\u0022\\/storage\\/a.jpg\\u0022, \\u0022https:\\/\\/cdn.x\\/b.jpg\\u0022, \\u0022..\\/c.jpg\\u0022], \\u0022videos\\u0022: [{\\u0022url\\u0022: \\u0022https:\\/\\/youtu.be\\/abc?t=1\\u0022}, {\\u0022x\\u0022: 1}], \\u0022description_text\\u0022: \\u0022\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022}'), catalog: JSON.parse('[{\\u0022slug\\u0022: \\u0022alpha\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/alpha\\u0022, \\u0022title\\u0022: \\u0022Alpha\\u0022, \\u0022developer\\u0022: \\u0022\\u0414\\u0435\\u0432 alpha\\u0022, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-alpha.am\\u0022, \\u0022city\\u0022: \\u0022\\u0415\\u0440\\u0435\\u0432\\u0430\\u043d\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022https:\\/\\/yandex.ru\\/map-widget\\/v1\\/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15\\u0022, \\u0022price\\u0022: \\u0022\\u043e\\u0442 \\u058f 450 000 \\/ \\u043c\\u00b2\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022https:\\/\\/wa.me\\/37499123456?text=hi\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022https:\\/\\/t.me\\/dev\\u0022, \\u0022gallery\\u0022: [\\u0022\\/storage\\/a.jpg\\u0022, \\u0022https:\\/\\/cdn.x\\/b.jpg\\u0022, \\u0022..\\/c.jpg\\u0022], \\u0022videos\\u0022: [{\\u0022url\\u0022: \\u0022https:\\/\\/youtu.be\\/abc?t=1\\u0022}, {\\u0022x\\u0022: 1}], \\u0022description_text\\u0022: \\u0022\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022}, {\\u0022slug\\u0022: \\u0022beta\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/beta\\u0022, \\u0022title\\u0022: \\u0022Beta\\u0022, \\u0022developer\\u0022: \\u0022\\u0414\\u0435\\u0432 beta\\u0022, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-beta.am\\u0022, \\u0022city\\u0022: \\u0022\\u0426\\u0430\\u0445\\u043a\\u0430\\u0434\\u0437\\u043e\\u0440\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022https:\\/\\/x\\/?ll=44.9%2C40.9\\u0022, \\u0022price\\u0022: \\u0022$ 1 200\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022\\u0022, \\u0022gallery\\u0022: null, \\u0022videos\\u0022: null, \\u0022description_text\\u0022: \\u0022Plain text\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022}]'), other: JSON.parse('{\\u0022slug\\u0022: \\u0022beta\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/beta\\u0022, \\u0022title\\u0022: \\u0022Beta\\u0022, \\u0022developer\\u0022: \\u0022\\u0414\\u0435\\u0432 beta\\u0022, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-beta.am\\u0022, \\u0022city\\u0022: \\u0022\\u0426\\u0430\\u0445\\u043a\\u0430\\u0434\\u0437\\u043e\\u0440\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022https:\\/\\/x\\/?ll=44.9%2C40.9\\u0022, \\u0022price\\u0022: \\u0022$ 1 200\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022\\u0022, \\u0022gallery\\u0022: null, \\u0022videos\\u0022: null, \\u0022description_text\\u0022: \\u0022Plain text\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022}'), num: JSON.parse('5'),bad: JSON.parse('{oops'), x: JSON.parse('\\x41')</script></html>", "https://ac-box.com/novostroyki/beta": "<html><script>related: JSON.parse('{\\u0022slug\\u0022: \\u0022alpha\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/alpha\\u0022, \\u0022title\\u0022: \\u0022Alpha From Related\\u0022, \\u0022developer\\u0022: \\u0022\\u0414\\u0435\\u0432 alpha\\u0022, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-alpha.am\\u0022, \\u0022city\\u0022: \\u0022\\u0415\\u0440\\u0435\\u0432\\u0430\\u043d\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022https:\\/\\/yandex.ru\\/map-widget\\/v1\\/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15\\u0022, \\u0022price\\u0022: \\u0022\\u043e\\u0442 \\u058f 450 000 \\/ \\u043c\\u00b2\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022https:\\/\\/wa.me\\/37499123456?text=hi\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022https:\\/\\/t.me\\/dev\\u0022, \\u0022gallery\\u0022: [\\u0022\\/storage\\/a.jpg\\u0022, \\u0022https:\\/\\/cdn.x\\/b.jpg\\u0022, \\u0022..\\/c.jpg\\u0022], \\u0022videos\\u0022: [{\\u0022url\\u0022: \\u0022https:\\/\\/youtu.be\\/abc?t=1\\u0022}, {\\u0022x\\u0022: 1}], \\u0022description_text\\u0022: \\u0022\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022, \\u0022extra_field\\u0022: \\u0022E\\u0022}'), initialBuilding: JSON.parse('{\\u0022slug\\u0022: \\u0022beta\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/beta\\u0022, \\u0022title\\u0022: \\u0022Beta\\u0022, \\u0022developer\\u0022: \\u0022\\u0414\\u0435\\u0432 beta\\u0022, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-beta.am\\u0022, \\u0022city\\u0022: \\u0022\\u0426\\u0430\\u0445\\u043a\\u0430\\u0434\\u0437\\u043e\\u0440\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022https:\\/\\/x\\/?ll=44.9%2C40.9\\u0022, \\u0022price\\u0022: \\u0022$ 1 200\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022\\u0022, \\u0022gallery\\u0022: null, \\u0022videos\\u0022: null, \\u0022description_text\\u0022: \\u0022Plain text\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022}'),</script></html>", "https://ac-box.com/novostroyki/gamma": "<html><script>related: JSON.parse('{\\u0022slug\\u0022: \\u0022gamma\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/gamma\\u0022, \\u0022title\\u0022: \\u0022G\\u0022, \\u0022developer\\u0022: null, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-gamma.am\\u0022, \\u0022city\\u0022: \\u0022Elsewhere\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022\\u0022, \\u0022price\\u0022: \\u0022\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022https:\\/\\/wa.me\\/37499123456?text=hi\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022https:\\/\\/t.me\\/dev\\u0022, \\u0022gallery\\u0022: [\\u0022\\/storage\\/a.jpg\\u0022, \\u0022https:\\/\\/cdn.x\\/b.jpg\\u0022, \\u0022..\\/c.jpg\\u0022], \\u0022videos\\u0022: [{\\u0022url\\u0022: \\u0022https:\\/\\/youtu.be\\/abc?t=1\\u0022}, {\\u0022x\\u0022: 1}], \\u0022description_text\\u0022: \\u0022\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022}'), initialBuilding: JSON.parse('{\\u0022slug\\u0022: \\u0022gamma\\u0022, \\u0022url\\u0022: \\u0022https:\\/\\/ac-box.com\\/novostroyki\\/gamma\\u0022, \\u0022title\\u0022: \\u0022Gamma 2\\u0022, \\u0022developer\\u0022: null, \\u0022developer_website\\u0022: \\u0022https:\\/\\/dev-gamma.am\\u0022, \\u0022city\\u0022: \\u0022Elsewhere\\u0022, \\u0022district\\u0022: \\u0022\\u0410\\u0440\\u0430\\u0431\\u043a\\u0438\\u0440\\u0022, \\u0022address\\u0022: \\u0022\\u041a\\u043e\\u043c\\u0438\\u0442\\u0430\\u0441\\u0430 1\\u0022, \\u0022completion\\u0022: \\u00222027\\u0022, \\u0022map_embed_url\\u0022: \\u0022\\u0022, \\u0022price\\u0022: \\u0022\\u0022, \\u0022developer_whatsapp_url\\u0022: \\u0022https:\\/\\/wa.me\\/37499123456?text=hi\\u0022, \\u0022developer_telegram_url\\u0022: \\u0022https:\\/\\/t.me\\/dev\\u0022, \\u0022gallery\\u0022: [\\u0022\\/storage\\/a.jpg\\u0022, \\u0022https:\\/\\/cdn.x\\/b.jpg\\u0022, \\u0022..\\/c.jpg\\u0022], \\u0022videos\\u0022: [{\\u0022url\\u0022: \\u0022https:\\/\\/youtu.be\\/abc?t=1\\u0022}, {\\u0022x\\u0022: 1}], \\u0022description_text\\u0022: \\u0022\\u0022, \\u0022description_html\\u0022: \\u0022<p>\\u041e\\u043f\\u0438\\u0441\\u0430\\u043d\\u0438\\u0435 &amp; <b>\\u0442\\u0435\\u043a\\u0441\\u0442<\\/b><\\/p>\\u0022}'),</script></html>"}, "newcity": {"https://newcity.am/en/projects": "<a href=\"https://newcity.am/en/projects/silver-residence\">x</a><a href=\"https://newcity.am/en/projects/no-address\">y</a><a href=\"https://newcity.am/en/projects/plain-title\">z</a><a href=\"https://newcity.am/en/projects/silver-residence\">dup</a>", "https://newcity.am/en/projects/silver-residence": "<html><head><meta name=\"description\" content=\"New City - Silver Residence (12 Komitas Ave, Arabkir) Completion: December 2026. Apartments &amp; more\"><meta property=\"og:image\" content=\"https://newcity.am/i/1.jpg\"><meta property=\"og:image\" content=\"https://newcity.am/i/2.jpg\"></head></html>", "https://newcity.am/en/projects/no-address": "<html><head><meta name=\"description\" content=\"New City - Nothing (no digits here) \"><meta property=\"og:image\" content=\"https://newcity.am/i/1.jpg\"><meta property=\"og:image\" content=\"https://newcity.am/i/2.jpg\"></head></html>", "https://newcity.am/en/projects/plain-title": "<meta name=\"description\" content=\"(Zeytun 5) Completion: 2028\"><meta property=\"og:image\" content=\"https://newcity.am/i/9.jpg\">"}},
  "geoln_urls": {"ok": ["https://geoln.com/ru/armenia/gyumri/gyumri-park", "https://geoln.com/ru/armenia/yerevan/arabkir-garden", "https://geoln.com/ru/armenia/yerevan/no-body", "https://geoln.com/ru/armenia/yerevan/small-one"]},
  "geoln_project": {"https://geoln.com/ru/armenia/yerevan/arabkir-garden": {"ok": {"source": "geoln", "source_url": "https://geoln.com/ru/armenia/yerevan/arabkir-garden", "title": "ЖК Арабкир Гарден", "developer": "Силва Групп", "developer_url": "", "city": "Yerevan", "district": "", "address": "ул. Комитаса 12", "lat": 40.2147, "lng": 44.5052, "price_min_usd_m2": 1185.0, "price_min_amd_m2": null, "price_currency_raw": "Цена от 1 185 $ за м2", "completion": "4 квартал 2099", "status": "under construction", "floors": "12", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://geoln.com/uploads/building_photos/aa11bb.large.jpg", "https://geoln.com/uploads/building_photos/cc22dd.large.jpg", "https://geoln.com/uploads/building_photos/ee33ff.large.jpg"], "videos": [], "description": "Современный жилой комплекс — «Арабкир». Закрытая территория."}}, "https://geoln.com/ru/armenia/yerevan/small-one": {"ok": {"source": "geoln", "source_url": "https://geoln.com/ru/armenia/yerevan/small-one", "title": "Small", "developer": "X", "developer_url": "", "city": "Yerevan", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2001", "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "about us"}}, "https://geoln.com/ru/armenia/yerevan/no-body": {"ok": {"source": "geoln", "source_url": "https://geoln.com/ru/armenia/yerevan/no-body", "title": "No body", "developer": "", "developer_url": "", "city": "Yerevan", "district": "", "address": "Str 1", "lat": 40.1, "lng": 44.1, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://cdn.geoln.com/a.large.jpg"], "videos": [], "description": ""}}, "https://geoln.com/ru/armenia/gyumri/gyumri-park": {"ok": {"source": "geoln", "source_url": "https://geoln.com/ru/armenia/gyumri/gyumri-park", "title": "", "developer": "", "developer_url": "", "city": "Gyumri", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2099", "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}}, "https://geoln.com/ru/armenia/yerevan/none": {"ok": null}},
  "scrape_geoln": {"ok": [{"source": "geoln", "source_url": "https://geoln.com/ru/armenia/gyumri/gyumri-park", "title": "", "developer": "", "developer_url": "", "city": "Gyumri", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2099", "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "geoln", "source_url": "https://geoln.com/ru/armenia/yerevan/arabkir-garden", "title": "ЖК Арабкир Гарден", "developer": "Силва Групп", "developer_url": "", "city": "Yerevan", "district": "", "address": "ул. Комитаса 12", "lat": 40.2147, "lng": 44.5052, "price_min_usd_m2": 1185.0, "price_min_amd_m2": null, "price_currency_raw": "Цена от 1 185 $ за м2", "completion": "4 квартал 2099", "status": "under construction", "floors": "12", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://geoln.com/uploads/building_photos/aa11bb.large.jpg", "https://geoln.com/uploads/building_photos/cc22dd.large.jpg", "https://geoln.com/uploads/building_photos/ee33ff.large.jpg"], "videos": [], "description": "Современный жилой комплекс — «Арабкир». Закрытая территория."}, {"source": "geoln", "source_url": "https://geoln.com/ru/armenia/yerevan/no-body", "title": "No body", "developer": "", "developer_url": "", "city": "Yerevan", "district": "", "address": "Str 1", "lat": 40.1, "lng": 44.1, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://cdn.geoln.com/a.large.jpg"], "videos": [], "description": ""}, {"source": "geoln", "source_url": "https://geoln.com/ru/armenia/yerevan/small-one", "title": "Small", "developer": "X", "developer_url": "", "city": "Yerevan", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2001", "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "about us"}]},
  "cam_project": {"https://www.construction.am/apartments-in-new-developments/silver-residence/": {"ok": {"source": "construction.am", "source_url": "https://www.construction.am/apartments-in-new-developments/silver-residence/", "title": "Silver Residence", "developer": "Dev & Co", "developer_url": "https://dev.example.am/", "city": "Yerevan", "district": "Arabkir", "address": "12 Komitas Ave., Yerevan, Silver Residence", "lat": 40.1971, "lng": 44.5144, "price_min_usd_m2": 1250.0, "price_min_amd_m2": null, "price_currency_raw": "$1,250 per m²", "completion": "2025", "status": "completed", "floors": "12", "type": "mixed", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://www.construction.am/images/apartmentimages/new/silver-residence/1.jpg"], "videos": ["https://www.youtube.com/embed/AbC123_-xYz", "https://youtu.be/AbC123_-xYz"], "description": "Modern complex with parking — ready."}}, "https://www.construction.am/apartments-in-new-developments/garden-villas/": {"ok": {"source": "construction.am", "source_url": "https://www.construction.am/apartments-in-new-developments/garden-villas/", "title": "Garden Villas", "developer": "Plain Builder", "developer_url": "", "city": "Yerevan", "district": "Nubarashen", "address": "Garden Villas", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": 450000.0, "price_currency_raw": "450,000 AMD per m2", "completion": "2027", "status": "under construction", "floors": "", "type": "commercial", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}}, "https://www.construction.am/apartments-in-new-developments/lonely/": {"ok": {"source": "construction.am", "source_url": "https://www.construction.am/apartments-in-new-developments/lonely/", "title": "Lonely Title", "developer": "", "developer_url": "", "city": "Lonely Title", "district": "Lonely Title", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "from 1,200 dollars", "completion": null, "status": null, "floors": "", "type": "mixed", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}}, "https://www.construction.am/apartments-in-new-developments/empty/": {"ok": null}},
  "scrape_cam": {"ok": [{"source": "construction.am", "source_url": "https://www.construction.am/apartments-in-new-developments/garden-villas/", "title": "Garden Villas", "developer": "Plain Builder", "developer_url": "", "city": "Yerevan", "district": "Nubarashen", "address": "Garden Villas", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": 450000.0, "price_currency_raw": "450,000 AMD per m2", "completion": "2027", "status": "under construction", "floors": "", "type": "commercial", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "construction.am", "source_url": "https://www.construction.am/apartments-in-new-developments/lonely/", "title": "Lonely Title", "developer": "", "developer_url": "", "city": "Lonely Title", "district": "Lonely Title", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "from 1,200 dollars", "completion": null, "status": null, "floors": "", "type": "mixed", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "construction.am", "source_url": "https://www.construction.am/apartments-in-new-developments/silver-residence/", "title": "Silver Residence", "developer": "Dev & Co", "developer_url": "https://dev.example.am/", "city": "Yerevan", "district": "Arabkir", "address": "12 Komitas Ave., Yerevan, Silver Residence", "lat": 40.1971, "lng": 44.5144, "price_min_usd_m2": 1250.0, "price_min_amd_m2": null, "price_currency_raw": "$1,250 per m²", "completion": "2025", "status": "completed", "floors": "12", "type": "mixed", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://www.construction.am/images/apartmentimages/new/silver-residence/1.jpg"], "videos": ["https://www.youtube.com/embed/AbC123_-xYz", "https://youtu.be/AbC123_-xYz"], "description": "Modern complex with parking — ready."}]},
  "etagi_project": {"123": {"item": {"newcomplex_id": 123, "nntr": "zhk-arabkir", "newcomplex_name": "ЖК Арабкир", "class": "newHouses", "builder": " Силва Групп ", "meta": {"city": "Ереван", "district": "Арабкир", "street": "Комитаса 1", "newcomplex": "N"}, "min_deadline": 8105, "price_m2": 1450, "main_photo": "https://img.etagi/1.jpg"}, "out": {"ok": {"source": "etagi", "source_url": "https://yerevan.etagi.com/en-us/zastr/jk/zhk-arabkir-123/", "title": "ЖК Арабкир", "developer": "Силва Групп", "developer_url": "", "city": "Yerevan", "district": "Арабкир", "address": "Комитаса 1", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": 1450.0, "price_min_amd_m2": null, "price_currency_raw": "from $1450/m² (etagi min price per m²)", "completion": "2026-Q1", "status": "under construction", "floors": "7", "type": "residential", "phones": ["+374 99 123456"], "email": "", "website": "", "social": {}, "images": ["https://img.etagi/1.jpg", "https://img.etagi/2.jpg"], "videos": [], "description": "Описание — ЖК"}}}, "7": {"item": {"newcomplex_id": 7, "class": "newHouses", "newcomplex_name": "", "meta": {"city": "Աբովյան", "newcomplex": "Fallback Name"}, "max_deadline": "8099", "price_m2": null}, "out": {"ok": {"source": "etagi", "source_url": "https://yerevan.etagi.com/en-us/zastr/jk/jk-7/", "title": "Fallback Name", "developer": "", "developer_url": "", "city": "Աբովյան", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2024-Q3", "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}}}, "8": {"item": {"newcomplex_id": 8, "nntr": "", "class": "newHouses", "newcomplex_name": "Երևան X", "meta": {"city": "Երևան"}, "builder": null, "min_deadline": 100, "price_m2": 0}, "out": {"ok": {"source": "etagi", "source_url": "https://yerevan.etagi.com/en-us/zastr/jk/jk-8/", "title": "Երևան X", "developer": "", "developer_url": "", "city": "Yerevan", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "d"}}}},
  "scrape_etagi": {"ok": [{"source": "etagi", "source_url": "https://yerevan.etagi.com/en-us/zastr/jk/zhk-arabkir-123/", "title": "ЖК Арабкир v2", "developer": "Силва Групп", "developer_url": "", "city": "Yerevan", "district": "Арабкир", "address": "Комитаса 1", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": 1450.0, "price_min_amd_m2": null, "price_currency_raw": "from $1450/m² (etagi min price per m²)", "completion": "2026-Q1", "status": "under construction", "floors": "7", "type": "residential", "phones": ["+374 99 123456"], "email": "", "website": "", "social": {}, "images": ["https://img.etagi/1.jpg", "https://img.etagi/2.jpg"], "videos": [], "description": "Описание — ЖК"}, {"source": "etagi", "source_url": "https://yerevan.etagi.com/en-us/zastr/jk/jk-7/", "title": "Fallback Name", "developer": "", "developer_url": "", "city": "Աբովյան", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2024-Q3", "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "etagi", "source_url": "https://yerevan.etagi.com/en-us/zastr/jk/jk-8/", "title": "Երևան X", "developer": "", "developer_url": "", "city": "Yerevan", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": "d"}]},
  "dignisi_project": {"https://dignisi.am/en/projects/arabkir-hills": {"ok": {"source": "dignisi", "source_url": "https://dignisi.am/en/projects/arabkir-hills", "title": "Arabkir Hills", "developer": "", "developer_url": "", "city": "Yerevan", "district": "Arabkir", "address": "Komitas 12", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": 1450.0, "price_min_amd_m2": null, "price_currency_raw": "from 1,450 $/m²", "completion": "Q4 2027", "status": "under construction", "floors": "9", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://nkar.dignisi.am/p/1.jpg"], "videos": [], "description": "A — <b>fine</b> place"}}, "https://dignisi.am/en/projects/ready-one": {"ok": {"source": "dignisi", "source_url": "https://dignisi.am/en/projects/ready-one", "title": "Ready One", "developer": "", "developer_url": "", "city": "Yerevan", "district": "Arabkir", "address": "Komitas 12", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": 650000.0, "price_currency_raw": "from 650,000 ֏/m²", "completion": "Q4 2027", "status": "completed", "floors": "9", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://nkar.dignisi.am/p/1.jpg"], "videos": [], "description": "A — <b>fine</b> place"}}, "https://dignisi.am/en/projects/planned": {"ok": {"source": "dignisi", "source_url": "https://dignisi.am/en/projects/planned", "title": "Planned", "developer": "", "developer_url": "", "city": "Yerevan", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "Q4 2027", "status": null, "floors": "9", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://nkar.dignisi.am/p/1.jpg"], "videos": [], "description": "A — <b>fine</b> place"}}, "https://dignisi.am/en/projects/dubai-tower": {"ok": null}, "https://dignisi.am/en/projects/dubai-yer": {"ok": {"source": "dignisi", "source_url": "https://dignisi.am/en/projects/dubai-yer", "title": "", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}}, "https://dignisi.am/en/projects/empty": {"ok": null}, "https://dignisi.am/en/projects/nold": {"ok": {"source": "dignisi", "source_url": "https://dignisi.am/en/projects/nold", "title": "", "developer": "", "developer_url": "", "city": "Yerevan", "district": "Arabkir", "address": "Komitas 12", "lat": null, "lng": null, "price_min_usd_m2": 1450.0, "price_min_amd_m2": null, "price_currency_raw": "from 1,450 $/m²", "completion": "Q4 2027", "status": "under construction", "floors": "9", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}}},
  "scrape_dignisi": {"ok": [{"source": "dignisi", "source_url": "https://dignisi.am/en/projects/arabkir-hills", "title": "Arabkir Hills", "developer": "", "developer_url": "", "city": "Yerevan", "district": "Arabkir", "address": "Komitas 12", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": 1450.0, "price_min_amd_m2": null, "price_currency_raw": "from 1,450 $/m²", "completion": "Q4 2027", "status": "under construction", "floors": "9", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://nkar.dignisi.am/p/1.jpg"], "videos": [], "description": "A — <b>fine</b> place"}, {"source": "dignisi", "source_url": "https://dignisi.am/en/projects/planned", "title": "Planned", "developer": "", "developer_url": "", "city": "Yerevan", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "Q4 2027", "status": null, "floors": "9", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://nkar.dignisi.am/p/1.jpg"], "videos": [], "description": "A — <b>fine</b> place"}, {"source": "dignisi", "source_url": "https://dignisi.am/en/projects/ready-one", "title": "Ready One", "developer": "", "developer_url": "", "city": "Yerevan", "district": "Arabkir", "address": "Komitas 12", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": 650000.0, "price_currency_raw": "from 650,000 ֏/m²", "completion": "Q4 2027", "status": "completed", "floors": "9", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": ["https://nkar.dignisi.am/p/1.jpg"], "videos": [], "description": "A — <b>fine</b> place"}]},
  "acbox_args": {"https://ac-box.com/novostroyki/alpha": {"ok": [["initialBuilding", {"slug": "alpha", "url": "https://ac-box.com/novostroyki/alpha", "title": "Alpha", "developer": "Дев alpha", "developer_website": "https://dev-alpha.am", "city": "Ереван", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://yandex.ru/map-widget/v1/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15", "price": "от ֏ 450 000 / м²", "developer_whatsapp_url": "https://wa.me/37499123456?text=hi", "developer_telegram_url": "https://t.me/dev", "gallery": ["/storage/a.jpg", "https://cdn.x/b.jpg", "../c.jpg"], "videos": [{"url": "https://youtu.be/abc?t=1"}, {"x": 1}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>"}], ["catalog", [{"slug": "alpha", "url": "https://ac-box.com/novostroyki/alpha", "title": "Alpha", "developer": "Дев alpha", "developer_website": "https://dev-alpha.am", "city": "Ереван", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://yandex.ru/map-widget/v1/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15", "price": "от ֏ 450 000 / м²", "developer_whatsapp_url": "https://wa.me/37499123456?text=hi", "developer_telegram_url": "https://t.me/dev", "gallery": ["/storage/a.jpg", "https://cdn.x/b.jpg", "../c.jpg"], "videos": [{"url": "https://youtu.be/abc?t=1"}, {"x": 1}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>"}, {"slug": "beta", "url": "https://ac-box.com/novostroyki/beta", "title": "Beta", "developer": "Дев beta", "developer_website": "https://dev-beta.am", "city": "Цахкадзор", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://x/?ll=44.9%2C40.9", "price": "$ 1 200", "developer_whatsapp_url": "", "developer_telegram_url": "", "gallery": null, "videos": null, "description_text": "Plain text", "description_html": "<p>Описание &amp; <b>текст</b></p>"}]], ["other", {"slug": "beta", "url": "https://ac-box.com/novostroyki/beta", "title": "Beta", "developer": "Дев beta", "developer_website": "https://dev-beta.am", "city": "Цахкадзор", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://x/?ll=44.9%2C40.9", "price": "$ 1 200", "developer_whatsapp_url": "", "developer_telegram_url": "", "gallery": null, "videos": null, "description_text": "Plain text", "description_html": "<p>Описание &amp; <b>текст</b></p>"}], ["num", 5]]}, "https://ac-box.com/novostroyki/beta": {"ok": [["related", {"slug": "alpha", "url": "https://ac-box.com/novostroyki/alpha", "title": "Alpha From Related", "developer": "Дев alpha", "developer_website": "https://dev-alpha.am", "city": "Ереван", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://yandex.ru/map-widget/v1/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15", "price": "от ֏ 450 000 / м²", "developer_whatsapp_url": "https://wa.me/37499123456?text=hi", "developer_telegram_url": "https://t.me/dev", "gallery": ["/storage/a.jpg", "https://cdn.x/b.jpg", "../c.jpg"], "videos": [{"url": "https://youtu.be/abc?t=1"}, {"x": 1}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>", "extra_field": "E"}], ["initialBuilding", {"slug": "beta", "url": "https://ac-box.com/novostroyki/beta", "title": "Beta", "developer": "Дев beta", "developer_website": "https://dev-beta.am", "city": "Цахкадзор", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://x/?ll=44.9%2C40.9", "price": "$ 1 200", "developer_whatsapp_url": "", "developer_telegram_url": "", "gallery": null, "videos": null, "description_text": "Plain text", "description_html": "<p>Описание &amp; <b>текст</b></p>"}]]}, "https://ac-box.com/novostroyki/gamma": {"ok": [["related", {"slug": "gamma", "url": "https://ac-box.com/novostroyki/gamma", "title": "G", "developer": null, "developer_website": "https://dev-gamma.am", "city": "Elsewhere", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "", "price": "", "developer_whatsapp_url": "https://wa.me/37499123456?text=hi", "developer_telegram_url": "https://t.me/dev", "gallery": ["/storage/a.jpg", "https://cdn.x/b.jpg", "../c.jpg"], "videos": [{"url": "https://youtu.be/abc?t=1"}, {"x": 1}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>"}], ["initialBuilding", {"slug": "gamma", "url": "https://ac-box.com/novostroyki/gamma", "title": "Gamma 2", "developer": null, "developer_website": "https://dev-gamma.am", "city": "Elsewhere", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "", "price": "", "developer_whatsapp_url": "https://wa.me/37499123456?text=hi", "developer_telegram_url": "https://t.me/dev", "gallery": ["/storage/a.jpg", "https://cdn.x/b.jpg", "../c.jpg"], "videos": [{"url": "https://youtu.be/abc?t=1"}, {"x": 1}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>"}]]}},
  "acbox_record": [
    {"b": {"slug": "alpha", "url": "https://ac-box.com/novostroyki/alpha", "title": "Alpha", "developer": "Дев alpha", "developer_website": "https://dev-alpha.am", "city": "Ереван", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://yandex.ru/map-widget/v1/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15", "price": "от ֏ 450 000 / м²", "developer_whatsapp_url": "https://wa.me/37499123456?text=hi", "developer_telegram_url": "https://t.me/dev", "gallery": ["/storage/a.jpg", "https://cdn.x/b.jpg", "../c.jpg"], "videos": [{"url": "https://youtu.be/abc?t=1"}, {"x": 1}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>"}, "out": {"ok": {"source": "ac-box", "source_url": "https://ac-box.com/novostroyki/alpha", "title": "Alpha", "developer": "Дев alpha", "developer_url": "https://dev-alpha.am", "city": "Yerevan", "district": "Арабкир", "address": "Комитаса 1", "lat": 40.21, "lng": 44.51, "price_min_usd_m2": null, "price_min_amd_m2": 450000.0, "price_currency_raw": "от ֏ 450 000 / м²", "completion": "2027", "status": null, "floors": "", "type": "residential", "phones": ["+37499123456"], "email": "", "website": "https://dev-alpha.am", "social": {"whatsapp": "https://wa.me/37499123456", "telegram": "https://t.me/dev"}, "images": ["https://ac-box.com/storage/a.jpg", "https://cdn.x/b.jpg", "https://ac-box.com/c.jpg"], "videos": ["https://youtu.be/abc"], "description": "Описание & текст"}}},
    {"b": {"slug": "beta", "url": "https://ac-box.com/novostroyki/beta", "title": "Beta", "developer": "Дев beta", "developer_website": "https://dev-beta.am", "city": "Цахкадзор", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://x/?ll=44.9%2C40.9", "price": "$ 1 200", "developer_whatsapp_url": "", "developer_telegram_url": "", "gallery": null, "videos": null, "description_text": "Plain text", "description_html": "<p>Описание &amp; <b>текст</b></p>"}, "out": {"ok": {"source": "ac-box", "source_url": "https://ac-box.com/novostroyki/beta", "title": "Beta", "developer": "Дев beta", "developer_url": "https://dev-beta.am", "city": "Tsaghkadzor", "district": "Арабкир", "address": "Комитаса 1", "lat": 40.9, "lng": 44.9, "price_min_usd_m2": 1200.0, "price_min_amd_m2": null, "price_currency_raw": "$ 1 200", "completion": "2027", "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "https://dev-beta.am", "social": {}, "images": [], "videos": [], "description": "Plain text"}}},
    {"b": {"slug": "gamma", "url": "https://ac-box.com/novostroyki/gamma", "title": "G", "developer": null, "developer_website": "https://dev-gamma.am", "city": "Elsewhere", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "", "price": "", "developer_whatsapp_url": "https://wa.me/37499123456?text=hi", "developer_telegram_url": "https://t.me/dev", "gallery": ["/storage/a.jpg", "https://cdn.x/b.jpg", "../c.jpg"], "videos": [{"url": "https://youtu.be/abc?t=1"}, {"x": 1}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>"}, "out": {"ok": {"source": "ac-box", "source_url": "https://ac-box.com/novostroyki/gamma", "title": "G", "developer": "", "developer_url": "https://dev-gamma.am", "city": "Elsewhere", "district": "Арабкир", "address": "Комитаса 1", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2027", "status": null, "floors": "", "type": "residential", "phones": ["+37499123456"], "email": "", "website": "https://dev-gamma.am", "social": {"whatsapp": "https://wa.me/37499123456", "telegram": "https://t.me/dev"}, "images": ["https://ac-box.com/storage/a.jpg", "https://cdn.x/b.jpg", "https://ac-box.com/c.jpg"], "videos": ["https://youtu.be/abc"], "description": "Описание & текст"}}},
    {"b": {}, "out": {"ok": {"source": "ac-box", "source_url": "", "title": "", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}}},
    {"b": {"slug": "w", "url": "https://ac-box.com/novostroyki/w", "title": "W", "developer": "Дев w", "developer_website": "https://dev-w.am", "city": "Ереван", "district": "Арабкир", "address": "Комитаса 1", "completion": "2027", "map_embed_url": "https://yandex.ru/map-widget/v1/?ll=44.5%2C40.2&pt=44.51%2C40.21&z=15", "price": "₽ 100", "developer_whatsapp_url": "https://wa.me/٣٤", "developer_telegram_url": "https://t.me/dev", "gallery": ["a"], "videos": [{"url": "u?x"}], "description_text": "", "description_html": "<p>Описание &amp; <b>текст</b></p>"}, "out": {"ok": {"source": "ac-box", "source_url": "https://ac-box.com/novostroyki/w", "title": "W", "developer": "Дев w", "developer_url": "https://dev-w.am", "city": "Yerevan", "district": "Арабкир", "address": "Комитаса 1", "lat": 40.21, "lng": 44.51, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2027", "status": null, "floors": "", "type": "residential", "phones": ["+٣٤"], "email": "", "website": "https://dev-w.am", "social": {"whatsapp": "https://wa.me/٣٤", "telegram": "https://t.me/dev"}, "images": ["https://ac-box.com/a"], "videos": ["u"], "description": "Описание & текст"}}},
  ],
  "scrape_acbox": {"ok": [{"source": "ac-box", "source_url": "https://ac-box.com/novostroyki/alpha", "title": "Alpha", "developer": "Дев alpha", "developer_url": "https://dev-alpha.am", "city": "Yerevan", "district": "Арабкир", "address": "Комитаса 1", "lat": 40.21, "lng": 44.51, "price_min_usd_m2": null, "price_min_amd_m2": 450000.0, "price_currency_raw": "от ֏ 450 000 / м²", "completion": "2027", "status": null, "floors": "", "type": "residential", "phones": ["+37499123456"], "email": "", "website": "https://dev-alpha.am", "social": {"whatsapp": "https://wa.me/37499123456", "telegram": "https://t.me/dev"}, "images": ["https://ac-box.com/storage/a.jpg", "https://cdn.x/b.jpg", "https://ac-box.com/c.jpg"], "videos": ["https://youtu.be/abc"], "description": "Описание & текст"}, {"source": "ac-box", "source_url": "https://ac-box.com/novostroyki/beta", "title": "Beta", "developer": "Дев beta", "developer_url": "https://dev-beta.am", "city": "Tsaghkadzor", "district": "Арабкир", "address": "Комитаса 1", "lat": 40.9, "lng": 44.9, "price_min_usd_m2": 1200.0, "price_min_amd_m2": null, "price_currency_raw": "$ 1 200", "completion": "2027", "status": null, "floors": "", "type": "residential", "phones": [], "email": "", "website": "https://dev-beta.am", "social": {}, "images": [], "videos": [], "description": "Plain text"}, {"source": "ac-box", "source_url": "https://ac-box.com/novostroyki/gamma", "title": "Gamma 2", "developer": "", "developer_url": "https://dev-gamma.am", "city": "Elsewhere", "district": "Арабкир", "address": "Комитаса 1", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2027", "status": null, "floors": "", "type": "residential", "phones": ["+37499123456"], "email": "", "website": "https://dev-gamma.am", "social": {"whatsapp": "https://wa.me/37499123456", "telegram": "https://t.me/dev"}, "images": ["https://ac-box.com/storage/a.jpg", "https://cdn.x/b.jpg", "https://ac-box.com/c.jpg"], "videos": ["https://youtu.be/abc"], "description": "Описание & текст"}]},
  "scrape_newcity": {"ok": [{"source": "newcity.am", "source_url": "https://newcity.am/en/projects/plain-title", "title": "Plain Title", "developer": "New City", "developer_url": "https://newcity.am", "city": "Yerevan", "district": "", "address": "Zeytun 5", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "2028", "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "https://newcity.am", "social": {}, "images": ["https://newcity.am/i/9.jpg"], "videos": [], "description": "(Zeytun 5) Completion: 2028"}, {"source": "newcity.am", "source_url": "https://newcity.am/en/projects/silver-residence", "title": "Silver Residence", "developer": "New City", "developer_url": "https://newcity.am", "city": "Yerevan", "district": "", "address": "12 Komitas Ave, Arabkir", "lat": null, "lng": null, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": "December 2026", "status": "under construction", "floors": "", "type": "residential", "phones": [], "email": "", "website": "https://newcity.am", "social": {}, "images": ["https://newcity.am/i/1.jpg", "https://newcity.am/i/2.jpg"], "videos": [], "description": "New City - Silver Residence (12 Komitas Ave, Arabkir) Completion: December 2026. Apartments & more"}]},
  "main_previous": [{"source": "construction.am", "source_url": "https://old/c1", "title": "Old CAM", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.2, "lng": 44.5, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": ["o"], "videos": [], "description": ""}, {"source": "geoln", "source_url": "https://old/g1", "title": "Old Geoln", "developer": "", "developer_url": "", "city": "", "district": "", "address": "a", "lat": 40.9, "lng": 44.9, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}, {"source": "etagi", "source_url": "https://old/e1", "title": "Old Etagi", "developer": "", "developer_url": "", "city": "", "district": "", "address": "", "lat": 40.8, "lng": 44.8, "price_min_usd_m2": null, "price_min_amd_m2": null, "price_currency_raw": "", "completion": null, "status": null, "floors": "", "type": null, "phones": [], "email": "", "website": "", "social": {}, "images": [], "videos": [], "description": ""}],
  "main_all": "[\n {\n  \"source\": \"ac-box\",\n  \"source_url\": \"https://ac-box.com/novostroyki/alpha\",\n  \"title\": \"Alpha\",\n  \"developer\": \"Дев alpha\",\n  \"developer_url\": \"https://dev-alpha.am\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Арабкир\",\n  \"address\": \"Комитаса 1\",\n  \"lat\": 40.21,\n  \"lng\": 44.51,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": 450000.0,\n  \"price_currency_raw\": \"от ֏ 450 000 / м²\",\n  \"completion\": \"2027\",\n  \"status\": null,\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [\n   \"+37499123456\"\n  ],\n  \"email\": \"\",\n  \"website\": \"https://dev-alpha.am\",\n  \"social\": {\n   \"whatsapp\": \"https://wa.me/37499123456\",\n   \"telegram\": \"https://t.me/dev\"\n  },\n  \"images\": [\n   \"https://ac-box.com/storage/a.jpg\",\n   \"https://cdn.x/b.jpg\",\n   \"https://ac-box.com/c.jpg\"\n  ],\n  \"videos\": [\n   \"https://youtu.be/abc\"\n  ],\n  \"description\": \"Описание & текст\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"etagi\",\n  \"source_url\": \"https://yerevan.etagi.com/en-us/zastr/jk/zhk-arabkir-123/\",\n  \"title\": \"ЖК Арабкир v2\",\n  \"developer\": \"Силва Групп\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Арабкир\",\n  \"address\": \"Комитаса 1\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": 1450.0,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"from $1450/m² (etagi min price per m²)\",\n  \"completion\": \"2026-Q1\",\n  \"status\": \"under construction\",\n  \"floors\": \"7\",\n  \"type\": \"residential\",\n  \"phones\": [\n   \"+374 99 123456\"\n  ],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://img.etagi/1.jpg\",\n   \"https://img.etagi/2.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"Описание — ЖК\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"dignisi\",\n  \"source_url\": \"https://dignisi.am/en/projects/arabkir-hills\",\n  \"title\": \"Arabkir Hills\",\n  \"developer\": \"\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Arabkir\",\n  \"address\": \"Komitas 12\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": 1450.0,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"from 1,450 $/m²\",\n  \"completion\": \"Q4 2027\",\n  \"status\": \"under construction\",\n  \"floors\": \"9\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://nkar.dignisi.am/p/1.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"A — <b>fine</b> place\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"dignisi\",\n  \"source_url\": \"https://dignisi.am/en/projects/ready-one\",\n  \"title\": \"Ready One\",\n  \"developer\": \"\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Arabkir\",\n  \"address\": \"Komitas 12\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": 650000.0,\n  \"price_currency_raw\": \"from 650,000 ֏/m²\",\n  \"completion\": \"Q4 2027\",\n  \"status\": \"completed\",\n  \"floors\": \"9\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://nkar.dignisi.am/p/1.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"A — <b>fine</b> place\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"ac-box\",\n  \"source_url\": \"https://ac-box.com/novostroyki/beta\",\n  \"title\": \"Beta\",\n  \"developer\": \"Дев beta\",\n  \"developer_url\": \"https://dev-beta.am\",\n  \"city\": \"Tsaghkadzor\",\n  \"district\": \"Арабкир\",\n  \"address\": \"Комитаса 1\",\n  \"lat\": 40.9,\n  \"lng\": 44.9,\n  \"price_min_usd_m2\": 1200.0,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"$ 1 200\",\n  \"completion\": \"2027\",\n  \"status\": null,\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"https://dev-beta.am\",\n  \"social\": {},\n  \"images\": [],\n  \"videos\": [],\n  \"description\": \"Plain text\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"ac-box\",\n  \"source_url\": \"https://ac-box.com/novostroyki/gamma\",\n  \"title\": \"Gamma 2\",\n  \"developer\": \"\",\n  \"developer_url\": \"https://dev-gamma.am\",\n  \"city\": \"Elsewhere\",\n  \"district\": \"Арабкир\",\n  \"address\": \"Комитаса 1\",\n  \"lat\": null,\n  \"lng\": null,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"2027\",\n  \"status\": null,\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [\n   \"+37499123456\"\n  ],\n  \"email\": \"\",\n  \"website\": \"https://dev-gamma.am\",\n  \"social\": {\n   \"whatsapp\": \"https://wa.me/37499123456\",\n   \"telegram\": \"https://t.me/dev\"\n  },\n  \"images\": [\n   \"https://ac-box.com/storage/a.jpg\",\n   \"https://cdn.x/b.jpg\",\n   \"https://ac-box.com/c.jpg\"\n  ],\n  \"videos\": [\n   \"https://youtu.be/abc\"\n  ],\n  \"description\": \"Описание & текст\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"newcity.am\",\n  \"source_url\": \"https://newcity.am/en/projects/plain-title\",\n  \"title\": \"Plain Title\",\n  \"developer\": \"New City\",\n  \"developer_url\": \"https://newcity.am\",\n  \"city\": \"Yerevan\",\n  \"district\": \"\",\n  \"address\": \"Zeytun 5\",\n  \"lat\": null,\n  \"lng\": null,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"2028\",\n  \"status\": \"under construction\",\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"https://newcity.am\",\n  \"social\": {},\n  \"images\": [\n   \"https://newcity.am/i/9.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"(Zeytun 5) Completion: 2028\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"newcity.am\",\n  \"source_url\": \"https://newcity.am/en/projects/silver-residence\",\n  \"title\": \"Silver Residence\",\n  \"developer\": \"New City\",\n  \"developer_url\": \"https://newcity.am\",\n  \"city\": \"Yerevan\",\n  \"district\": \"\",\n  \"address\": \"12 Komitas Ave, Arabkir\",\n  \"lat\": null,\n  \"lng\": null,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"December 2026\",\n  \"status\": \"under construction\",\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"https://newcity.am\",\n  \"social\": {},\n  \"images\": [\n   \"https://newcity.am/i/1.jpg\",\n   \"https://newcity.am/i/2.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"New City - Silver Residence (12 Komitas Ave, Arabkir) Completion: December 2026. Apartments & more\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"dignisi\",\n  \"source_url\": \"https://dignisi.am/en/projects/planned\",\n  \"title\": \"Planned\",\n  \"developer\": \"\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"\",\n  \"address\": \"\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"Q4 2027\",\n  \"status\": null,\n  \"floors\": \"9\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://nkar.dignisi.am/p/1.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"A — <b>fine</b> place\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"construction.am\",\n  \"source_url\": \"https://old/c1\",\n  \"title\": \"Old CAM\",\n  \"developer\": \"\",\n  \"developer_url\": \"\",\n  \"city\": \"\",\n  \"district\": \"\",\n  \"address\": \"\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": null,\n  \"status\": null,\n  \"floors\": \"\",\n  \"type\": null,\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"o\"\n  ],\n  \"videos\": [],\n  \"description\": \"\",\n  \"alt_source_urls\": []\n }\n]",
  "main_some": "[\n {\n  \"source\": \"dignisi\",\n  \"source_url\": \"https://dignisi.am/en/projects/arabkir-hills\",\n  \"title\": \"Arabkir Hills\",\n  \"developer\": \"\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Arabkir\",\n  \"address\": \"Komitas 12\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": 1450.0,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"from 1,450 $/m²\",\n  \"completion\": \"Q4 2027\",\n  \"status\": \"under construction\",\n  \"floors\": \"9\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://nkar.dignisi.am/p/1.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"A — <b>fine</b> place\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"dignisi\",\n  \"source_url\": \"https://dignisi.am/en/projects/ready-one\",\n  \"title\": \"Ready One\",\n  \"developer\": \"\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Arabkir\",\n  \"address\": \"Komitas 12\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": 650000.0,\n  \"price_currency_raw\": \"from 650,000 ֏/m²\",\n  \"completion\": \"Q4 2027\",\n  \"status\": \"completed\",\n  \"floors\": \"9\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://nkar.dignisi.am/p/1.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"A — <b>fine</b> place\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"newcity.am\",\n  \"source_url\": \"https://newcity.am/en/projects/plain-title\",\n  \"title\": \"Plain Title\",\n  \"developer\": \"New City\",\n  \"developer_url\": \"https://newcity.am\",\n  \"city\": \"Yerevan\",\n  \"district\": \"\",\n  \"address\": \"Zeytun 5\",\n  \"lat\": null,\n  \"lng\": null,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"2028\",\n  \"status\": \"under construction\",\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"https://newcity.am\",\n  \"social\": {},\n  \"images\": [\n   \"https://newcity.am/i/9.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"(Zeytun 5) Completion: 2028\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"newcity.am\",\n  \"source_url\": \"https://newcity.am/en/projects/silver-residence\",\n  \"title\": \"Silver Residence\",\n  \"developer\": \"New City\",\n  \"developer_url\": \"https://newcity.am\",\n  \"city\": \"Yerevan\",\n  \"district\": \"\",\n  \"address\": \"12 Komitas Ave, Arabkir\",\n  \"lat\": null,\n  \"lng\": null,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"December 2026\",\n  \"status\": \"under construction\",\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"https://newcity.am\",\n  \"social\": {},\n  \"images\": [\n   \"https://newcity.am/i/1.jpg\",\n   \"https://newcity.am/i/2.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"New City - Silver Residence (12 Komitas Ave, Arabkir) Completion: December 2026. Apartments & more\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"dignisi\",\n  \"source_url\": \"https://dignisi.am/en/projects/planned\",\n  \"title\": \"Planned\",\n  \"developer\": \"\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"\",\n  \"address\": \"\",\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"Q4 2027\",\n  \"status\": null,\n  \"floors\": \"9\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://nkar.dignisi.am/p/1.jpg\"\n  ],\n  \"videos\": [],\n  \"description\": \"A — <b>fine</b> place\",\n  \"alt_source_urls\": []\n }\n]",
  "main_fresh": "[\n {\n  \"source\": \"ac-box\",\n  \"source_url\": \"https://ac-box.com/novostroyki/alpha\",\n  \"title\": \"Alpha\",\n  \"developer\": \"Дев alpha\",\n  \"developer_url\": \"https://dev-alpha.am\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Арабкир\",\n  \"address\": \"Комитаса 1\",\n  \"lat\": 40.21,\n  \"lng\": 44.51,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": 450000.0,\n  \"price_currency_raw\": \"от ֏ 450 000 / м²\",\n  \"completion\": \"2027\",\n  \"status\": null,\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [\n   \"+37499123456\"\n  ],\n  \"email\": \"\",\n  \"website\": \"https://dev-alpha.am\",\n  \"social\": {\n   \"whatsapp\": \"https://wa.me/37499123456\",\n   \"telegram\": \"https://t.me/dev\"\n  },\n  \"images\": [\n   \"https://ac-box.com/storage/a.jpg\",\n   \"https://cdn.x/b.jpg\",\n   \"https://ac-box.com/c.jpg\"\n  ],\n  \"videos\": [\n   \"https://youtu.be/abc\"\n  ],\n  \"description\": \"Описание & текст\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"construction.am\",\n  \"source_url\": \"https://www.construction.am/apartments-in-new-developments/silver-residence/\",\n  \"title\": \"Silver Residence\",\n  \"developer\": \"Dev & Co\",\n  \"developer_url\": \"https://dev.example.am/\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Arabkir\",\n  \"address\": \"12 Komitas Ave., Yerevan, Silver Residence\",\n  \"lat\": 40.1971,\n  \"lng\": 44.5144,\n  \"price_min_usd_m2\": 1250.0,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"$1,250 per m²\",\n  \"completion\": \"2025\",\n  \"status\": \"completed\",\n  \"floors\": \"12\",\n  \"type\": \"mixed\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [\n   \"https://www.construction.am/images/apartmentimages/new/silver-residence/1.jpg\"\n  ],\n  \"videos\": [\n   \"https://www.youtube.com/embed/AbC123_-xYz\",\n   \"https://youtu.be/AbC123_-xYz\"\n  ],\n  \"description\": \"Modern complex with parking — ready.\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"ac-box\",\n  \"source_url\": \"https://ac-box.com/novostroyki/beta\",\n  \"title\": \"Beta\",\n  \"developer\": \"Дев beta\",\n  \"developer_url\": \"https://dev-beta.am\",\n  \"city\": \"Tsaghkadzor\",\n  \"district\": \"Арабкир\",\n  \"address\": \"Комитаса 1\",\n  \"lat\": 40.9,\n  \"lng\": 44.9,\n  \"price_min_usd_m2\": 1200.0,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"$ 1 200\",\n  \"completion\": \"2027\",\n  \"status\": null,\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"https://dev-beta.am\",\n  \"social\": {},\n  \"images\": [],\n  \"videos\": [],\n  \"description\": \"Plain text\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"ac-box\",\n  \"source_url\": \"https://ac-box.com/novostroyki/gamma\",\n  \"title\": \"Gamma 2\",\n  \"developer\": \"\",\n  \"developer_url\": \"https://dev-gamma.am\",\n  \"city\": \"Elsewhere\",\n  \"district\": \"Арабкир\",\n  \"address\": \"Комитаса 1\",\n  \"lat\": null,\n  \"lng\": null,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": null,\n  \"price_currency_raw\": \"\",\n  \"completion\": \"2027\",\n  \"status\": null,\n  \"floors\": \"\",\n  \"type\": \"residential\",\n  \"phones\": [\n   \"+37499123456\"\n  ],\n  \"email\": \"\",\n  \"website\": \"https://dev-gamma.am\",\n  \"social\": {\n   \"whatsapp\": \"https://wa.me/37499123456\",\n   \"telegram\": \"https://t.me/dev\"\n  },\n  \"images\": [\n   \"https://ac-box.com/storage/a.jpg\",\n   \"https://cdn.x/b.jpg\",\n   \"https://ac-box.com/c.jpg\"\n  ],\n  \"videos\": [\n   \"https://youtu.be/abc\"\n  ],\n  \"description\": \"Описание & текст\",\n  \"alt_source_urls\": []\n },\n {\n  \"source\": \"construction.am\",\n  \"source_url\": \"https://www.construction.am/apartments-in-new-developments/garden-villas/\",\n  \"title\": \"Garden Villas\",\n  \"developer\": \"Plain Builder\",\n  \"developer_url\": \"\",\n  \"city\": \"Yerevan\",\n  \"district\": \"Nubarashen\",\n  \"address\": \"Garden Villas\",\n  \"lat\": null,\n  \"lng\": null,\n  \"price_min_usd_m2\": null,\n  \"price_min_amd_m2\": 450000.0,\n  \"price_currency_raw\": \"450,000 AMD per m2\",\n  \"completion\": \"2027\",\n  \"status\": \"under construction\",\n  \"floors\": \"\",\n  \"type\": \"commercial\",\n  \"phones\": [],\n  \"email\": \"\",\n  \"website\": \"\",\n  \"social\": {},\n  \"images\": [],\n  \"videos\": [],\n  \"description\": \"\",\n  \"alt_source_urls\": []\n }\n]",
  "fetch": [
    {"url": "https://geoln.com/ru/armenia?page=2", "body": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "files": {"https_geoln_com_ru_armenia_page_2.html": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}, "first": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "second": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "ncalls": 1, "headers": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", "en,ru;q=0.8", 40]},
    {"url": "https://x.am/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/p/end.html?q=ժ", "body": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "files": {"https_x_am_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p_p.html": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}, "first": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "second": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "ncalls": 1, "headers": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", "en,ru;q=0.8", 40]},
    {"url": "https://x.am/small", "body": "tiny", "files": {"https_x_am_small.html": "tiny"}, "first": "tiny", "second": "tiny", "ncalls": 2, "headers": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", "en,ru;q=0.8", 40]},
    {"url": "https://x.am/captcha", "body": "<html><title>Bot Verification</title>cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", "files": {}, "first": "", "second": "", "ncalls": 2, "headers": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", "en,ru;q=0.8", 40]},
    {"url": "https://x.am/ž/Ժ", "body": "éééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé", "files": {"https_x_am.html": "éééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé"}, "first": "éééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé", "second": "éééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé", "ncalls": 1, "headers": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", "en,ru;q=0.8", 40]},
    {"url": "https://x.am/fail", "body": null, "files": {}, "first": "", "second": "", "ncalls": 6, "headers": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", "en,ru;q=0.8", 40]},
  ],
};
