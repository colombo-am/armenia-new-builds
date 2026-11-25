import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { HTTPError, client } from "../fetch.ts";
import * as K from "../karucapatoxic.ts";
import { pyDumps } from "../pycompat.ts";

type Case = { ok: unknown } | { error: string };
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const tmp = (): string => mkdtempSync(join(tmpdir(), "kp-"));

/** `fn()` must give the Python result: the same value, or an exception when Python raised one. */
async function same(label: string, expected: Case, fn: () => unknown): Promise<void> {
  if ("error" in expected) await assert.rejects(async () => fn(), () => true, label);
  else assert.deepEqual(plain(await fn()), expected.ok, label);
}

/** Serve `pages` (site path -> body) through `client.request`; unknown paths answer 404. */
function site(pages: Record<string, string>): { requests: string[] } {
  const requests: string[] = [];
  K.PATHS.cache = tmp();
  mock.method(client, "request", async (url: string) => {
    requests.push(url);
    const body = pages[url.slice(K.BASE.length)];
    if (body === undefined) throw new HTTPError(url, 404);
    return body;
  });
  return { requests };
}

test.afterEach(() => mock.restoreAll());

test("rscText joins the flight chunks like Python", async () => {
  for (const c of GOLDEN.rsc_text) await same(c.html.slice(0, 40), c.out, () => K.rscText(c.html));
});

test("iterObjects decodes JSON objects at each anchor and skips broken ones", async () => {
  for (const c of GOLDEN.iter_objects) await same(c.anchor, c.out, () => K.iterObjects(c.txt, c.anchor));
});

test("markerFromEmbed matches Python on DMS labels, padding variants and malformed base64", async () => {
  for (const c of GOLDEN.marker) await same(String(c.url), c.out, () => K.markerFromEmbed(c.url));
});

test("coordsFromEmbed reads the viewport centre", async () => {
  for (const c of GOLDEN.coords) await same(String(c.url), c.out, () => K.coordsFromEmbed(c.url));
});

test("clean strips with Python's whitespace set", async () => {
  for (const c of GOLDEN.clean) await same(JSON.stringify(c.v), c.out, () => K.clean(c.v));
});

test("listBuildings, buildingDetail and developerInfo parse the site fixtures", async () => {
  site(GOLDEN.pages);
  assert.deepEqual(plain(await K.listBuildings()), GOLDEN.list_buildings.ok);
  for (const [bid, out] of Object.entries<Case>(GOLDEN.building_detail)) await same(bid, out, () => K.buildingDetail(bid));
  for (const [slug, out] of Object.entries<Case>(GOLDEN.developer_info)) await same(slug, out, () => K.developerInfo(slug));
});

test("buildingDetail merges objects smallest first and drops empty values", async () => {
  site(GOLDEN.pages);
  const { detail } = await K.buildingDetail("arabkir-garden");
  assert.equal(detail.name, "Arabkir Garden");
  assert.equal(detail.address, undefined);
  assert.equal(detail.short, true);
});

test("buildingDetail tolerates JSON-LD that is not an object (Python raised AttributeError)", async () => {
  site({ "/en/x": '<script type="application/ld+json">["list"]</script><script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[{"name":"a"}]}</script>' });
  const r = await K.buildingDetail("x");
  assert.deepEqual(r.crumbs, ["a"]);
});

test("normalize matches Python on the fixtures and on odd shapes", async () => {
  for (const c of [...GOLDEN.normalize, ...GOLDEN.normalize_odd]) await same(String(c.base.id), c.out, () => K.normalize(c.base, c.extra));
});

test("main writes the same bytes as Python (indent 1, raw Unicode, no trailing newline)", async () => {
  site(GOLDEN.pages);
  K.PATHS.out = join(tmp(), "web", "data", "karucapatoxic.json");
  mock.method(console, "error", () => {});
  assert.equal(await K.main(), 0);
  const got = readFileSync(K.PATHS.out, "utf8");
  assert.equal(got, GOLDEN.main_out.replace(/^(\s*(?:"(?:[^"\\]|\\.)*": )?-?\d+)\.0(,?)$/gm, "$1$2"));
  assert.ok(!got.endsWith("\n"));
});

test("fetch keeps the cache layout: file name from the path, files under 1000 bytes refetched", async () => {
  for (const c of GOLDEN.fetch) {
    const { requests } = site({ [c.path]: c.body });
    const headers: unknown[] = [];
    mock.method(client, "request", async (url: string, o: { headers: Record<string, string> }) => {
      requests.push(url);
      headers.push(o.headers["User-Agent"]);
      return c.body;
    });
    assert.equal(await K.fetch(c.path), c.body);
    assert.equal(await K.fetch(c.path), c.body);
    const { readdirSync } = await import("node:fs");
    const files = Object.fromEntries(readdirSync(K.PATHS.cache).map((n) => [n, readFileSync(join(K.PATHS.cache, n), "utf8")]));
    assert.deepEqual(files, c.files, c.path);
    assert.equal(requests.length, c.calls, c.path);
    assert.equal(headers[0], c.first[0]);
    mock.restoreAll();
  }
});

test("fetch reports a failing page with the path", async () => {
  site({});
  await assert.rejects(K.fetch("/en/missing"), /fetch \/en\/missing failed: HTTP 404/);
});

test("rawDecode returns the value and its end, and rejects what Python's raw_decode rejects", () => {
  assert.deepEqual(K.rawDecode('xx{"a":[1,{"b":"}"}]} tail', 2), [{ a: [1, { b: "}" }] }, 21]);
  assert.deepEqual(K.rawDecode('"a\\"b"rest'), ["a\"b", 6]);
  assert.deepEqual(K.rawDecode("-12.5e3,"), [-12500, 7]);
  assert.deepEqual(K.rawDecode("null"), [null, 4]);
  for (const bad of ['{"a":1', '{"a" 1}', "[1,]", '"open', "nope", "{'a':1}", ""]) assert.throws(() => K.rawDecode(bad), SyntaxError, bad);
});

test("mapPool keeps order, bounds concurrency and propagates the first failure", async () => {
  let live = 0;
  let peak = 0;
  const out = await K.mapPool([30, 5, 20, 1, 10, 2], 3, async (ms, i) => {
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, ms));
    live--;
    return `${i}:${ms}`;
  });
  assert.deepEqual(out, ["0:30", "1:5", "2:20", "3:1", "4:10", "5:2"]);
  assert.equal(peak, 3);
  assert.deepEqual(await K.mapPool([], 4, async (x) => x), []);
  await assert.rejects(K.mapPool([1, 2, 3], 2, async (x) => { if (x === 2) throw new Error("boom"); return x; }), /boom/);
});

test("committed web/data/karucapatoxic.json round-trips through the TS writer", { skip: !existsSync(join(import.meta.dirname, "..", "..", "web", "data", "karucapatoxic.json")) }, () => {
  const text = readFileSync(join(import.meta.dirname, "..", "..", "web", "data", "karucapatoxic.json"), "utf8");
  const intFloats = text.replace(/^(\s*(?:"(?:[^"\\]|\\.)*": )?-?\d+)\.0(,?)$/gm, "$1$2");
  assert.equal(pyDumps(JSON.parse(text), { ensureAscii: false, indent: 1 }), intFloats);
});

/** Expected values below were produced by running the Python implementation (scraper/*.py) on the same inputs. */
// eslint-disable-next-line
const GOLDEN: Record<string, any> = {
  "rsc_text": [
    {"html": "<html><head></head><body><script>self.__next_f.push([1,\"1:\\\"$Sreact.fragment\\\"\\n\"])</script><script>self.__next_f.push([1,\"2:{\\\"title\\\":\\\"\\u053f\\u0561\\u0580\\u0578\\u0582\\u0581\\u0561\\u057a\\u0561\\u057f \\\\\\\"X\\\\\\\" \\u056a\\u056f\\\"}\\n\"])</script></body></html>", "out": {"ok": "1:\"$Sreact.fragment\"\n2:{\"title\":\"Կարուցապատ \\\"X\\\" ժկ\"}\n"}},
    {"html": "<html><head></head><body><script>self.__next_f.push([1,\"{\\\"a\\\":\\\"Новостройка «Парк»\\\",\\\"b\\\":\\\"line\\\\nbreak\\\",\\\"c\\\":\\\"  sep 🏠\\\"}\"])</script></body></html>", "out": {"ok": "{\"a\":\"Новостройка «Парк»\",\"b\":\"line\\nbreak\",\"c\":\"  sep 🏠\"}"}},
    {"html": "<script>self.__next_f.push([1,\"half\"])</script><script>self.__next_f.push([2,\"skipped\"])</script>", "out": {"ok": "half"}},
    {"html": "no scripts here", "out": {"ok": ""}},
    {"html": "<script>self.__next_f.push([1,\"bad \\x escape\"])</script>", "out": {"error": "JSONDecodeError"}},
  ],
  "iter_objects": [{"txt": "7:{\"id\":\"alpha\",\"name\":\"A } tricky { name\",\"tags\":[\"x\",\"y\"],\"n\":{\"deep\":[1,2,{\"z\":null}]}}\nnoise {\"id\":\"alpha\",\"extra\":\"Ժ\\\"quoted\\\"\",\"price\":{\"min\":1.5,\"max\":2}}\n{\"id\":\"alpha\"  broken\n{\"id\":\"alpha\",\"tail\":\"unterminated", "anchor": "{\"id\":\"alpha\"", "out": {"ok": [{"id": "alpha", "name": "A } tricky { name", "tags": ["x", "y"], "n": {"deep": [1, 2, {"z": null}]}}, {"id": "alpha", "extra": "Ժ\"quoted\"", "price": {"min": 1.5, "max": 2}}]}}, {"txt": "{\"id\":3,\"url\":\"s\"}{\"id\":4}", "anchor": "{\"id\":", "out": {"ok": [{"id": 3, "url": "s"}, {"id": 4}]}}, {"txt": "[{\"id\":\"q\"}]", "anchor": "{\"id\":\"q\"", "out": {"ok": [{"id": "q"}]}}],
  "marker": [
    {"url": null, "out": {"ok": [null, null]}},
    {"url": "", "out": {"ok": [null, null]}},
    {"url": "https://x/y?pb=!1m3!2d44.5!3d40.2", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2z!5e0", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDEwJzAiTiA0NMKwMzEnMzAuMjUiRQ!5e0!3m2!1sen", "out": {"ok": [40.166666666666664, 44.52506944444444]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDEwJzAiTiA0NMKwMzEnMzAuMjUiRQ==!5e0!3m2!1sen", "out": {"ok": [40.166666666666664, 44.52506944444444]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDEwJzAiTiA0NMKwMzEnMzAuMjUiRQ!5e0!3m2!1sen", "out": {"ok": [40.166666666666664, 44.52506944444444]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDEwJzAiTiA0NMKwMzEnMzAuMjUiRQ==!5e0!3m2!1sen", "out": {"ok": [40.166666666666664, 44.52506944444444]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zMzPCsDUxJzU0LjUiUyAxNTHCsDEyJzM1LjEiVw!5e0!3m2!1sen", "out": {"ok": [-33.86513888888889, -151.20974999999999]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zMzPCsDUxJzU0LjUiUyAxNTHCsDEyJzM1LjEiVw==!5e0!3m2!1sen", "out": {"ok": [-33.86513888888889, -151.20974999999999]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zMzPCsDUxJzU0LjUiUyAxNTHCsDEyJzM1LjEiVw!5e0!3m2!1sen", "out": {"ok": [-33.86513888888889, -151.20974999999999]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zMzPCsDUxJzU0LjUiUyAxNTHCsDEyJzM1LjEiVw==!5e0!3m2!1sen", "out": {"ok": [-33.86513888888889, -151.20974999999999]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTg!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTg==!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTg!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTg==!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zbm8gZG1zIGhlcmU!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zbm8gZG1zIGhlcmU=!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zbm8gZG1zIGhlcmU!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zbm8gZG1zIGhlcmU=!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJFIDQxwrAwJzAiTg!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJFIDQxwrAwJzAiTg==!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJFIDQxwrAwJzAiTg!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJFIDQxwrAwJzAiTg==!5e0!3m2!1sen", "out": {"ok": [null, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUuNi43Ik4gNDTCsDMwJzU2LjgiRQ!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUuNi43Ik4gNDTCsDMwJzU2LjgiRQ==!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUuNi43Ik4gNDTCsDMwJzU2LjgiRQ!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUuNi43Ik4gNDTCsDMwJzU2LjgiRQ==!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0Jy4iTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0Jy4iTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0Jy4iTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0Jy4iTiA0NMKwMzAnNTYuOCJF!5e0!3m2!1sen", "out": {"error": "ValueError"}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJO!5e0!3m2!1sen", "out": {"ok": [44.51577777777778, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJO!5e0!3m2!1sen", "out": {"ok": [44.51577777777778, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJO!5e0!3m2!1sen", "out": {"ok": [44.51577777777778, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJO!5e0!3m2!1sen", "out": {"ok": [44.51577777777778, null]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2z1LXWgNaH1aHVtiA0MMKwMTQnNTIuNiJOIDQ0wrAzMCc1Ni44IkU!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2z1LXWgNaH1aHVtiA0MMKwMTQnNTIuNiJOIDQ0wrAzMCc1Ni44IkU=!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2z1LXWgNaH1aHVtiA0MMKwMTQnNTIuNiJOIDQ0wrAzMCc1Ni44IkU!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://www.google.com/maps/embed?pb=!1m18!2z1LXWgNaH1aHVtiA0MMKwMTQnNTIuNiJOIDQ0wrAzMCc1Ni44IkU=!5e0!3m2!1sen", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF=", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF==", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF===", "out": {"ok": [40.24794444444444, 44.51577777777778]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJ", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJ=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJ==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJ===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOC", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOC=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOC==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOC===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuO", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuO=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuO==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuO===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYu", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYu=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYu==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYu===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTY", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTY=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTY==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTY===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNT", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNT=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNT==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNT===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnN", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnN=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnN==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnN===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAn", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAn=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAn==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAn===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zTyGJMuH_bEL===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zIeL2HPcHyGcFRl===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zPnXNY==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zIHa/===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zo76umfXfKm/r5kJP-1VrT+1FJ==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zs/6ILi8IHn5==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zxsC7tVO/HbkQfyy/KV5zjR3==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z1twdTKWTddB+XhkAS1voQ-G===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zyyzyN9zHYIa4UOrGNATMuDJawTgsu===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zO+79===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zKSNrh9UCau=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zDmLhuVtc_qcYezdZ/tDDj8h=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zs5suKcNd8Zra9A9sKPxZ9W3==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zy7z", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zUVQDT7S8sTQCBNR3YbDgbl_e==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z1QHt61_QT", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z4XATWS8PHp9NHfYjFM_5DI4p_-Zj===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z9_fhZ5R1Py4oJe2Jb==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zPTuSgR7cMy+UcU3-zr1ZtoLuCr===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zCxql-IOdNKhiFXi=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z2hzT-/pLjHX2JiCLhKcIhP6Br1i=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zeO=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zGXZnnal5_=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zsCgEBC_Y-===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z5N3/y_nb=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zZRzsGQBJg3U", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zw_k=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zlF6XUi5AhuqpfEnbtXAqwK8==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zZf_ALhLSzFyCmmdKT===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zp/TkSF-2_R_CdKDFRuNw5GCf+==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z6", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z_LI8gJhead6/wJ9kFZJSqgmR", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zH+iMb+lk777PZnK8", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z6J_5ixaaJL=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zhuQ-jOud/+yDUA+5zmS1swoP==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zp==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zyPZBlgvIyxJu2jGjNGkTfi3-oYv===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zDzaKG05Rk+GQV81rkmghzem9yPVUJ=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z/c5q52RYfLWrLoevh=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zC0x0awirH/juQ_bLifxz53nCQE28+", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zy75=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zNcTTN6KFAQdEmQg3OMJmYxhcAB==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zjof8efD0nHCY/1K==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z2vd/Er1u===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zAl_Ia/Z==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zYd7chlN/Xc+1HSyGbDS1GHXy5==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zOKVqYX7Enwvq4VNAKjKs1Paw==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zn3LG8Zv5Ypu8D0fzFwE7IHgYI==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2ziqFhojmAIDdN===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z7xg3/Q/XBmTepo6uK-ZyUf0", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zE9pU2NJhKaM1/5WdR16eP==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zjivghZ4fXf=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zkYpIy==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z_dM7ENA8=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2z5vFldPGYYJv-W5hANsbEvrSFagE=", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zBp0vXnJaE/9I0MyTLUyi0kn1Gnt===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zCuZyzaA3U2OLzu===", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zUQBGSyLv_VSskUVINx+ZmQF9o", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zxLUczZ8XbFzUxtPTfYFE==", "out": {"ok": [null, null]}},
    {"url": "https://m/embed?pb=!2zx6n1==", "out": {"ok": [null, null]}},
  ],
  "coords": [
    {"url": null, "out": {"ok": [null, null]}},
    {"url": "", "out": {"ok": [null, null]}},
    {"url": "https://x/y?pb=!1m3!2d44.5052!3d40.2147", "out": {"ok": [40.2147, 44.5052]}},
    {"url": "!2d-44.5!3d-40.25", "out": {"ok": [-40.25, -44.5]}},
    {"url": "!2d44!3d40", "out": {"ok": [null, null]}},
    {"url": "!3d40.2!2d44.5", "out": {"ok": [40.2, 44.5]}},
    {"url": "!2d44.5", "out": {"ok": [null, null]}},
  ],
  "clean": [
    {"v": "  x ", "out": {"ok": "x"}},
    {"v": "", "out": {"ok": null}},
    {"v": "   ", "out": {"ok": null}},
    {"v": null, "out": {"ok": null}},
    {"v": 5, "out": {"ok": null}},
    {"v": " Ա ", "out": {"ok": "Ա"}},
    {"v": "﻿x﻿", "out": {"ok": "﻿x﻿"}},
    {"v": "\u001fz\u001f", "out": {"ok": "z"}},
    {"v": "a b", "out": {"ok": "a b"}},
    {"v": ["x"], "out": {"ok": null}},
    {"v": "y", "out": {"ok": "y"}},
  ],
  "pages": {"/en": "<html><head></head><body><script>self.__next_f.push([1,\"5:{\\\"x\\\":1,\\\"listBuildings\\\":[{\\\"id\\\": \\\"arabkir-garden\\\", \\\"title_en\\\": \\\" Arabkir Garden \\\", \\\"title_ru\\\": \\\"Арабкир Гарден\\\", \\\"title_am\\\": \\\"Արաբկիր Գարդեն\\\", \\\"address_en\\\": \\\"12 Komitas Ave\\\", \\\"googleMap\\\": \\\"https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3048.4!2d44.5!3d40.2!2m3!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0\\\", \\\"price\\\": {\\\"min\\\": 1200, \\\"max\\\": 1800, \\\"currency\\\": \\\"USD\\\"}, \\\"minApartmentPrice\\\": 85000.5, \\\"minApartmentPriceSquare\\\": 42.5, \\\"endDate\\\": \\\"2027-06-30T00:00:00.000Z\\\", \\\"active\\\": true, \\\"new\\\": true, \\\"type\\\": \\\"building\\\", \\\"images\\\": [\\\"/img/a.jpg\\\", \\\"/img/b.jpg\\\"], \\\"gaActiveUsers\\\": 17, \\\"incomeTaxRefund\\\": \\\"yes\\\"}, {\\\"id\\\": \\\"nor-nork-5\\\", \\\"title_en\\\": \\\"\\\", \\\"title_ru\\\": \\\"Нор Норк 5\\\", \\\"title_am\\\": null, \\\"address_en\\\": null, \\\"googleMap\\\": \\\"https://www.google.com/maps/embed?pb=!1m3!2d44.55!3d40.19\\\", \\\"price\\\": {}, \\\"minApartmentPrice\\\": 0, \\\"endDate\\\": null, \\\"active\\\": false, \\\"new\\\": false, \\\"type\\\": \\\"building\\\", \\\"images\\\": []}, {\\\"id\\\": \\\"bare\\\", \\\"title_am\\\": \\\"Միայն հայերեն\\\"}],\\\"y\\\":2}\\n\"])</script></body></html>", "/en/arabkir-garden": "<html><head><script type=\"application/ld+json\">{\"@type\": \"RealEstateListing\", \"description\": \"  Premium complex — Arabkir \", \"provider\": {\"name\": \"Silva Group\", \"url\": \"https://karucapatoxic.am/en/silva-group/\"}, \"about\": {\"geo\": {\"latitude\": 40.2147, \"longitude\": 44.5052}, \"address\": {\"addressRegion\": \"Yerevan\", \"addressLocality\": \"Arabkir\"}}}</script><script type=\"application/ld+json\">{\"@type\": \"BreadcrumbList\", \"itemListElement\": [{\"name\": \"Home\"}, {\"name\": \"Yerevan\"}, {\"name\": \"Arabkir\"}, {\"name\": \"Arabkir Garden\"}]}</script><script type=\"application/ld+json\">{not json</script><script type=\"application/ld+json\">{\"@type\": \"Other\"}</script></head><body><script>self.__next_f.push([1,\"12:{\\\"id\\\":\\\"arabkir-garden\\\",\\\"name\\\":\\\"Short\\\"}\\n{\\\"id\\\":\\\"arabkir-garden\\\",\\\"name\\\":\\\"Arabkir Garden\\\",\\\"address\\\":\\\"\\\",\\\"address_en\\\":\\\"12 Komitas Avenue, Arabkir\\\",\\\"address_am\\\":\\\"Կոմիտասի 12\\\",\\\"sales_address_en\\\":\\\"Office 3\\\",\\\"googleMap\\\":\\\"https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3048.4!2d44.5!3d40.2!2m3!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0\\\",\\\"startDate\\\":\\\"2024-01-15T00:00:00Z\\\",\\\"endDate\\\":\\\"2027-07-01T00:00:00Z\\\",\\\"soldOut\\\":false,\\\"propertyCondition\\\":\\\"newly_built\\\",\\\"prices\\\":[{\\\"floors\\\":\\\"2-5\\\",\\\"rooms\\\":\\\"2\\\",\\\"price\\\":1500},{\\\"floors\\\":\\\" \\\",\\\"rooms\\\":\\\"3\\\",\\\"price\\\":0},\\\"junk\\\",{\\\"price\\\":1700,\\\"rooms\\\":3}],\\\"pricesByType\\\":[{\\\"rooms\\\":1,\\\"min\\\":1100},\\\"x\\\",{\\\"rooms\\\":2,\\\"min\\\":1200}],\\\"floors\\\":\\\"9\\\",\\\"renovation\\\":\\\" white frame \\\",\\\"phones\\\":[\\\"+37411111111\\\"],\\\"email\\\":\\\"a@b.am\\\",\\\"link\\\":\\\"https://arabkir.example.am\\\",\\\"facebook\\\":\\\" https://fb.com/ag \\\",\\\"instagram\\\":\\\"\\\",\\\"telegram\\\":null,\\\"youtube\\\":\\\"y\\\",\\\"tiktok\\\":5,\\\"workingHours\\\":[{\\\"d\\\":\\\"Mon\\\",\\\"h\\\":\\\"9-18\\\"}],\\\"images\\\":[\\\"/other.jpg\\\"],\\\"videos\\\":[\\\"https://y.be/1\\\",5,null],\\\"priceUpdated\\\":\\\"2026-11-01T10:00:00Z\\\",\\\"minApartmentPrice\\\":90000}\\n{\\\"id\\\":\\\"arabkir-garden\\\",\\\"short\\\":true}\\n\"])</script></body></html>", "/en/nor-nork-5": "<html><head><script type=\"application/ld+json\">{\"@type\": \"RealEstateListing\", \"provider\": {\"name\": \"Beta\", \"url\": \"beta\"}, \"about\": {\"geo\": {\"latitude\": 40.2, \"longitude\": 44.5}}}</script><script type=\"application/ld+json\">{\"@type\": \"BreadcrumbList\", \"itemListElement\": [{\"name\": \"Home\"}, {\"name\": \"Yerevan\"}]}</script></head><body><script>self.__next_f.push([1,\"12:{\\\"id\\\":\\\"nor-nork-5\\\",\\\"name\\\":\\\"NN\\\",\\\"address_am\\\":\\\"Նոր Նորք\\\"}\\n\"])</script></body></html>", "/en/bare": "<html><head></head><body><script>self.__next_f.push([1,\"12:\\n\"])</script></body></html>", "/en/silva-group": "<html><head></head><body><script>self.__next_f.push([1,\"3:{\\\"id\\\":9,\\\"name\\\":\\\"Decoy\\\",\\\"url\\\":\\\"other\\\"}\\n4:{\\\"id\\\":7,\\\"name\\\":\\\"Silva Group\\\",\\\"url\\\":\\\"silva-group\\\",\\\"link\\\":\\\" https://silva.am \\\",\\\"logo\\\":\\\"/logos/silva.png\\\",\\\"description\\\":{\\\"en\\\":\\\"Builder since 2001\\\"}}\\n\"])</script></body></html>", "/en/beta": "<html><head></head><body><script>self.__next_f.push([1,\"{\\\"id\\\":2,\\\"name\\\":\\\"Beta\\\",\\\"url\\\":\\\"beta\\\",\\\"logo\\\":\\\"https://cdn/x.png\\\",\\\"description\\\":\\\"plain string\\\"}\"])</script></body></html>"},
  "list_buildings": {"ok": [{"id": "arabkir-garden", "title_en": " Arabkir Garden ", "title_ru": "Арабкир Гарден", "title_am": "Արաբկիր Գարդեն", "address_en": "12 Komitas Ave", "googleMap": "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3048.4!2d44.5!3d40.2!2m3!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0", "price": {"min": 1200, "max": 1800, "currency": "USD"}, "minApartmentPrice": 85000.5, "minApartmentPriceSquare": 42.5, "endDate": "2027-06-30T00:00:00.000Z", "active": true, "new": true, "type": "building", "images": ["/img/a.jpg", "/img/b.jpg"], "gaActiveUsers": 17, "incomeTaxRefund": "yes"}, {"id": "nor-nork-5", "title_en": "", "title_ru": "Нор Норк 5", "title_am": null, "address_en": null, "googleMap": "https://www.google.com/maps/embed?pb=!1m3!2d44.55!3d40.19", "price": {}, "minApartmentPrice": 0, "endDate": null, "active": false, "new": false, "type": "building", "images": []}, {"id": "bare", "title_am": "Միայն հայերեն"}]},
  "building_detail": {"arabkir-garden": {"ok": {"detail": {"id": "arabkir-garden", "name": "Arabkir Garden", "short": true, "address_en": "12 Komitas Avenue, Arabkir", "address_am": "Կոմիտասի 12", "sales_address_en": "Office 3", "googleMap": "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3048.4!2d44.5!3d40.2!2m3!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0", "startDate": "2024-01-15T00:00:00Z", "endDate": "2027-07-01T00:00:00Z", "soldOut": false, "propertyCondition": "newly_built", "prices": [{"floors": "2-5", "rooms": "2", "price": 1500}, {"floors": " ", "rooms": "3", "price": 0}, "junk", {"price": 1700, "rooms": 3}], "pricesByType": [{"rooms": 1, "min": 1100}, "x", {"rooms": 2, "min": 1200}], "floors": "9", "renovation": " white frame ", "phones": ["+37411111111"], "email": "a@b.am", "link": "https://arabkir.example.am", "facebook": " https://fb.com/ag ", "youtube": "y", "tiktok": 5, "workingHours": [{"d": "Mon", "h": "9-18"}], "images": ["/other.jpg"], "videos": ["https://y.be/1", 5, null], "priceUpdated": "2026-11-01T10:00:00Z", "minApartmentPrice": 90000}, "ld": {"@type": "RealEstateListing", "description": "  Premium complex — Arabkir ", "provider": {"name": "Silva Group", "url": "https://karucapatoxic.am/en/silva-group/"}, "about": {"geo": {"latitude": 40.2147, "longitude": 44.5052}, "address": {"addressRegion": "Yerevan", "addressLocality": "Arabkir"}}}, "crumbs": ["Home", "Yerevan", "Arabkir", "Arabkir Garden"]}}, "nor-nork-5": {"ok": {"detail": {"id": "nor-nork-5", "name": "NN", "address_am": "Նոր Նորք"}, "ld": {"@type": "RealEstateListing", "provider": {"name": "Beta", "url": "beta"}, "about": {"geo": {"latitude": 40.2, "longitude": 44.5}}}, "crumbs": ["Home", "Yerevan"]}}, "bare": {"ok": {"detail": {}, "ld": {}, "crumbs": []}}},
  "developer_info": {"silva-group": {"ok": {"id": 7, "name": "Silva Group", "url": "silva-group", "link": " https://silva.am ", "logo": "/logos/silva.png", "description": {"en": "Builder since 2001"}}}, "beta": {"ok": {"id": 2, "name": "Beta", "url": "beta", "logo": "https://cdn/x.png", "description": "plain string"}}},
  "normalize": [{"base": {"id": "arabkir-garden", "title_en": " Arabkir Garden ", "title_ru": "Арабкир Гарден", "title_am": "Արաբկիր Գարդեն", "address_en": "12 Komitas Ave", "googleMap": "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3048.4!2d44.5!3d40.2!2m3!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0", "price": {"min": 1200, "max": 1800, "currency": "USD"}, "minApartmentPrice": 85000.5, "minApartmentPriceSquare": 42.5, "endDate": "2027-06-30T00:00:00.000Z", "active": true, "new": true, "type": "building", "images": ["/img/a.jpg", "/img/b.jpg"], "gaActiveUsers": 17, "incomeTaxRefund": "yes"}, "extra": {"detail": {"id": "arabkir-garden", "name": "Arabkir Garden", "short": true, "address_en": "12 Komitas Avenue, Arabkir", "address_am": "Կոմիտասի 12", "sales_address_en": "Office 3", "googleMap": "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3048.4!2d44.5!3d40.2!2m3!2zNDDCsDE0JzUyLjYiTiA0NMKwMzAnNTYuOCJF!5e0", "startDate": "2024-01-15T00:00:00Z", "endDate": "2027-07-01T00:00:00Z", "soldOut": false, "propertyCondition": "newly_built", "prices": [{"floors": "2-5", "rooms": "2", "price": 1500}, {"floors": " ", "rooms": "3", "price": 0}, "junk", {"price": 1700, "rooms": 3}], "pricesByType": [{"rooms": 1, "min": 1100}, "x", {"rooms": 2, "min": 1200}], "floors": "9", "renovation": " white frame ", "phones": ["+37411111111"], "email": "a@b.am", "link": "https://arabkir.example.am", "facebook": " https://fb.com/ag ", "youtube": "y", "tiktok": 5, "workingHours": [{"d": "Mon", "h": "9-18"}], "images": ["/other.jpg"], "videos": ["https://y.be/1", 5, null], "priceUpdated": "2026-11-01T10:00:00Z", "minApartmentPrice": 90000}, "ld": {"@type": "RealEstateListing", "description": "  Premium complex — Arabkir ", "provider": {"name": "Silva Group", "url": "https://karucapatoxic.am/en/silva-group/"}, "about": {"geo": {"latitude": 40.2147, "longitude": 44.5052}, "address": {"addressRegion": "Yerevan", "addressLocality": "Arabkir"}}}, "crumbs": ["Home", "Yerevan", "Arabkir", "Arabkir Garden"]}, "out": {"ok": {"id": "kp-arabkir-garden", "source": "karucapatoxic", "source_url": "https://karucapatoxic.am/en/arabkir-garden", "title": "Arabkir Garden", "title_am": "Արաբկիր Գարդեն", "title_ru": "Арабкир Гарден", "developer": "Silva Group", "developer_slug": "silva-group", "region": "Yerevan", "district": "Arabkir", "address": "12 Komitas Avenue, Arabkir", "sales_address": "Office 3", "lat": 40.24794444444444, "lng": 44.51577777777778, "price_m2_min": 1200, "price_m2_max": 1800, "currency": "USD", "min_apartment_price": 90000, "min_area_m2": 42.5, "completion": "2027-07-01", "start": "2024-01-15", "sold_out": false, "address_am": "Կոմիտասի 12", "property_condition": "newly_built", "prices_by_floor": [{"floors": "2-5", "rooms": "2", "price": 1500}, {"floors": null, "rooms": null, "price": 1700}], "prices_by_rooms": [{"rooms": 1, "min": 1100}, {"rooms": 2, "min": 1200}], "floors": "9", "active": true, "is_new": true, "type": "building", "income_tax_refund": true, "renovation": "white frame", "phones": ["+37411111111"], "email": "a@b.am", "website": "https://arabkir.example.am", "social": {"facebook": "https://fb.com/ag", "youtube": "y"}, "working_hours": [{"d": "Mon", "h": "9-18"}], "images": ["/img/a.jpg", "/img/b.jpg"], "videos": ["https://y.be/1"], "description": "Premium complex — Arabkir", "popularity": 17, "price_updated": "2026-11-01"}}}, {"base": {"id": "nor-nork-5", "title_en": "", "title_ru": "Нор Норк 5", "title_am": null, "address_en": null, "googleMap": "https://www.google.com/maps/embed?pb=!1m3!2d44.55!3d40.19", "price": {}, "minApartmentPrice": 0, "endDate": null, "active": false, "new": false, "type": "building", "images": []}, "extra": {"detail": {"id": "nor-nork-5", "name": "NN", "address_am": "Նոր Նորք"}, "ld": {"@type": "RealEstateListing", "provider": {"name": "Beta", "url": "beta"}, "about": {"geo": {"latitude": 40.2, "longitude": 44.5}}}, "crumbs": ["Home", "Yerevan"]}, "out": {"ok": {"id": "kp-nor-nork-5", "source": "karucapatoxic", "source_url": "https://karucapatoxic.am/en/nor-nork-5", "title": "Нор Норк 5", "title_am": null, "title_ru": "Нор Норк 5", "developer": "Beta", "developer_slug": "beta", "region": null, "district": null, "address": null, "sales_address": null, "lat": 40.2, "lng": 44.5, "price_m2_min": null, "price_m2_max": null, "currency": null, "min_apartment_price": 0, "min_area_m2": null, "completion": null, "start": null, "sold_out": false, "address_am": "Նոր Նորք", "property_condition": null, "prices_by_floor": [], "prices_by_rooms": [], "floors": null, "active": false, "is_new": false, "type": "building", "income_tax_refund": false, "renovation": null, "phones": [], "email": null, "website": null, "social": {}, "working_hours": [], "images": [], "videos": [], "description": null, "popularity": null, "price_updated": null}}}, {"base": {"id": "bare", "title_am": "Միայն հայերեն"}, "extra": {"detail": {}, "ld": {}, "crumbs": []}, "out": {"ok": {"id": "kp-bare", "source": "karucapatoxic", "source_url": "https://karucapatoxic.am/en/bare", "title": "Միայն հայերեն", "title_am": "Միայն հայերեն", "title_ru": null, "developer": null, "developer_slug": null, "region": null, "district": null, "address": null, "sales_address": null, "lat": null, "lng": null, "price_m2_min": null, "price_m2_max": null, "currency": null, "min_apartment_price": null, "min_area_m2": null, "completion": null, "start": null, "sold_out": false, "address_am": null, "property_condition": null, "prices_by_floor": [], "prices_by_rooms": [], "floors": null, "active": null, "is_new": null, "type": null, "income_tax_refund": false, "renovation": null, "phones": [], "email": null, "website": null, "social": {}, "working_hours": [], "images": [], "videos": [], "description": null, "popularity": null, "price_updated": null}}}],
  "normalize_odd": [{"base": {"id": "x1", "price": {"min": 5}, "images": null, "minApartmentPrice": 0, "incomeTaxRefund": "no"}, "extra": {"detail": {"minApartmentPrice": 0, "renovation": 3, "soldOut": "yes", "prices": [{"price": 5}], "videos": null}, "ld": {}, "crumbs": ["a", "b", "c"]}, "out": {"ok": {"id": "kp-x1", "source": "karucapatoxic", "source_url": "https://karucapatoxic.am/en/x1", "title": null, "title_am": null, "title_ru": null, "developer": null, "developer_slug": null, "region": null, "district": "b", "address": null, "sales_address": null, "lat": null, "lng": null, "price_m2_min": 5, "price_m2_max": null, "currency": null, "min_apartment_price": 0, "min_area_m2": null, "completion": null, "start": null, "sold_out": true, "address_am": null, "property_condition": null, "prices_by_floor": [{"floors": null, "rooms": null, "price": 5}], "prices_by_rooms": [], "floors": null, "active": null, "is_new": null, "type": null, "income_tax_refund": false, "renovation": 3, "phones": [], "email": null, "website": null, "social": {}, "working_hours": [], "images": [], "videos": [], "description": null, "popularity": null, "price_updated": null}}}, {"base": {"id": 5, "title_ru": "  "}, "extra": {"detail": {"startDate": "", "endDate": "20260101", "googleMap": "!2zNDHCsDAnMCJTIDQ0wrAwJzAiVw"}, "ld": {"about": {"geo": {"latitude": 0, "longitude": 0}, "address": {"addressLocality": " "}}, "provider": {"url": "https://k.am/en//"}}, "crumbs": ["a", null, "c"]}, "out": {"ok": {"id": "kp-5", "source": "karucapatoxic", "source_url": "https://karucapatoxic.am/en/5", "title": null, "title_am": null, "title_ru": null, "developer": null, "developer_slug": "en", "region": null, "district": null, "address": null, "sales_address": null, "lat": -41.0, "lng": -44.0, "price_m2_min": null, "price_m2_max": null, "currency": null, "min_apartment_price": null, "min_area_m2": null, "completion": "20260101", "start": null, "sold_out": false, "address_am": null, "property_condition": null, "prices_by_floor": [], "prices_by_rooms": [], "floors": null, "active": null, "is_new": null, "type": null, "income_tax_refund": false, "renovation": null, "phones": [], "email": null, "website": null, "social": {}, "working_hours": [], "images": [], "videos": [], "description": null, "popularity": null, "price_updated": null}}}],
  "main_out": "[\n {\n  \"id\": \"kp-arabkir-garden\",\n  \"source\": \"karucapatoxic\",\n  \"source_url\": \"https://karucapatoxic.am/en/arabkir-garden\",\n  \"title\": \"Arabkir Garden\",\n  \"title_am\": \"Արաբկիր Գարդեն\",\n  \"title_ru\": \"Арабкир Гарден\",\n  \"developer\": \"Silva Group\",\n  \"developer_slug\": \"silva-group\",\n  \"region\": \"Yerevan\",\n  \"district\": \"Arabkir\",\n  \"address\": \"12 Komitas Avenue, Arabkir\",\n  \"sales_address\": \"Office 3\",\n  \"lat\": 40.24794444444444,\n  \"lng\": 44.51577777777778,\n  \"price_m2_min\": 1200,\n  \"price_m2_max\": 1800,\n  \"currency\": \"USD\",\n  \"min_apartment_price\": 90000,\n  \"min_area_m2\": 42.5,\n  \"completion\": \"2027-07-01\",\n  \"start\": \"2024-01-15\",\n  \"sold_out\": false,\n  \"address_am\": \"Կոմիտասի 12\",\n  \"property_condition\": \"newly_built\",\n  \"prices_by_floor\": [\n   {\n    \"floors\": \"2-5\",\n    \"rooms\": \"2\",\n    \"price\": 1500\n   },\n   {\n    \"floors\": null,\n    \"rooms\": null,\n    \"price\": 1700\n   }\n  ],\n  \"prices_by_rooms\": [\n   {\n    \"rooms\": 1,\n    \"min\": 1100\n   },\n   {\n    \"rooms\": 2,\n    \"min\": 1200\n   }\n  ],\n  \"floors\": \"9\",\n  \"active\": true,\n  \"is_new\": true,\n  \"type\": \"building\",\n  \"income_tax_refund\": true,\n  \"renovation\": \"white frame\",\n  \"phones\": [\n   \"+37411111111\"\n  ],\n  \"email\": \"a@b.am\",\n  \"website\": \"https://arabkir.example.am\",\n  \"social\": {\n   \"facebook\": \"https://fb.com/ag\",\n   \"youtube\": \"y\"\n  },\n  \"working_hours\": [\n   {\n    \"d\": \"Mon\",\n    \"h\": \"9-18\"\n   }\n  ],\n  \"images\": [\n   \"/img/a.jpg\",\n   \"/img/b.jpg\"\n  ],\n  \"videos\": [\n   \"https://y.be/1\"\n  ],\n  \"description\": \"Premium complex — Arabkir\",\n  \"popularity\": 17,\n  \"price_updated\": \"2026-11-01\",\n  \"developer_website\": \"https://silva.am\",\n  \"developer_logo\": \"https://karucapatoxic.am/logos/silva.png\",\n  \"developer_about\": \"Builder since 2001\"\n },\n {\n  \"id\": \"kp-nor-nork-5\",\n  \"source\": \"karucapatoxic\",\n  \"source_url\": \"https://karucapatoxic.am/en/nor-nork-5\",\n  \"title\": \"Нор Норк 5\",\n  \"title_am\": null,\n  \"title_ru\": \"Нор Норк 5\",\n  \"developer\": \"Beta\",\n  \"developer_slug\": \"beta\",\n  \"region\": null,\n  \"district\": null,\n  \"address\": null,\n  \"sales_address\": null,\n  \"lat\": 40.2,\n  \"lng\": 44.5,\n  \"price_m2_min\": null,\n  \"price_m2_max\": null,\n  \"currency\": null,\n  \"min_apartment_price\": 0,\n  \"min_area_m2\": null,\n  \"completion\": null,\n  \"start\": null,\n  \"sold_out\": false,\n  \"address_am\": \"Նոր Նորք\",\n  \"property_condition\": null,\n  \"prices_by_floor\": [],\n  \"prices_by_rooms\": [],\n  \"floors\": null,\n  \"active\": false,\n  \"is_new\": false,\n  \"type\": \"building\",\n  \"income_tax_refund\": false,\n  \"renovation\": null,\n  \"phones\": [],\n  \"email\": null,\n  \"website\": null,\n  \"social\": {},\n  \"working_hours\": [],\n  \"images\": [],\n  \"videos\": [],\n  \"description\": null,\n  \"popularity\": null,\n  \"price_updated\": null,\n  \"developer_website\": null,\n  \"developer_logo\": \"https://cdn/x.png\",\n  \"developer_about\": null\n },\n {\n  \"id\": \"kp-bare\",\n  \"source\": \"karucapatoxic\",\n  \"source_url\": \"https://karucapatoxic.am/en/bare\",\n  \"title\": \"Միայն հայերեն\",\n  \"title_am\": \"Միայն հայերեն\",\n  \"title_ru\": null,\n  \"developer\": null,\n  \"developer_slug\": null,\n  \"region\": null,\n  \"district\": null,\n  \"address\": null,\n  \"sales_address\": null,\n  \"lat\": null,\n  \"lng\": null,\n  \"price_m2_min\": null,\n  \"price_m2_max\": null,\n  \"currency\": null,\n  \"min_apartment_price\": null,\n  \"min_area_m2\": null,\n  \"completion\": null,\n  \"start\": null,\n  \"sold_out\": false,\n  \"address_am\": null,\n  \"property_condition\": null,\n  \"prices_by_floor\": [],\n  \"prices_by_rooms\": [],\n  \"floors\": null,\n  \"active\": null,\n  \"is_new\": null,\n  \"type\": null,\n  \"income_tax_refund\": false,\n  \"renovation\": null,\n  \"phones\": [],\n  \"email\": null,\n  \"website\": null,\n  \"social\": {},\n  \"working_hours\": [],\n  \"images\": [],\n  \"videos\": [],\n  \"description\": null,\n  \"popularity\": null,\n  \"price_updated\": null,\n  \"developer_website\": null,\n  \"developer_logo\": null,\n  \"developer_about\": null\n }\n]",
  "fetch": [
    {"path": "/en/foo-bar", "body": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "files": {"en_foo_bar.html": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}, "calls": 1, "first": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", 30], "ret": true},
    {"path": "/en/with space/ü?q=1&a=b", "body": "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyԺ", "files": {"en_with_space_q_1_a_b.html": "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyԺ"}, "calls": 1, "first": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", 30], "ret": true},
    {"path": "/", "body": "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", "files": {".html": "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"}, "calls": 1, "first": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", 30], "ret": true},
    {"path": "/en/small", "body": "tiny", "files": {"en_small.html": "tiny"}, "calls": 2, "first": ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", 30], "ret": true},
  ],
};
