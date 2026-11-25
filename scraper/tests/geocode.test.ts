import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { client } from "../fetch.ts";
import * as G from "../geocode.ts";
import { pyDumps } from "../pycompat.ts";

const real = client.request;
const here = new URL("..", import.meta.url).pathname;
let calls: string[] = [];
let answers: Record<string, unknown> = {};

const row = (lat: number, lon: number, type: string) => [{ lat: String(lat), lon: String(lon), addresstype: type, display_name: `shown ${type}` }];

function fresh(initial?: Record<string, unknown>): string {
  G.paths.cache = join(mkdtempSync(join(tmpdir(), "geocode-")), "cache.json");
  if (initial) writeFileSync(G.paths.cache, pyDumps(initial, { ensureAscii: false, indent: 0 }));
  G._reset();
  return G.paths.cache;
}

beforeEach(() => {
  calls = [];
  answers = {};
  client.request = async (url) => {
    calls.push(decodeURIComponent(url.replaceAll("+", " ")));
    const q = new URL(url).searchParams.get("q")!;
    if (!(q in answers)) throw new Error("network");
    return JSON.stringify(answers[q]);
  };
  fresh();
});

test("the request carries the Nominatim parameters and the project user agent", async () => {
  let seen: { url: string; headers?: Record<string, string>; timeout?: number } | null = null;
  client.request = async (url, options) => {
    seen = { url, ...options };
    return "[]";
  };
  assert.equal(await G._query("Aivazovsky 5, Yerevan, Armenia"), null);
  assert.equal(seen!.url, "https://nominatim.openstreetmap.org/search?q=Aivazovsky+5%2C+Yerevan%2C+Armenia&format=jsonv2&countrycodes=am&limit=1&addressdetails=0");
  assert.deepEqual(seen!.headers, { "User-Agent": "armenia-new-builds-map/1.0 (research prototype)", "Accept-Language": "en" });
  assert.equal(seen!.timeout, 20);
});

test("a hit inside Armenia is cached with Python's json layout; a miss is cached as null", async () => {
  const file = fresh();
  answers["Aivazovsky 5, Yerevan, Armenia"] = row(40.2, 44.5, "house");
  answers["Nowhere, Armenia"] = [];
  assert.deepEqual(await G._query("Aivazovsky 5, Yerevan, Armenia"), { lat: 40.2, lng: 44.5, type: "house", display: "shown house" });
  assert.equal(await G._query("Nowhere, Armenia"), null);
  assert.equal(readFileSync(file, "utf8"), '{\n"Aivazovsky 5, Yerevan, Armenia": {\n"lat": 40.2,\n"lng": 44.5,\n"type": "house",\n"display": "shown house"\n},\n"Nowhere, Armenia": null\n}');
  await G._query("Nowhere, Armenia");
  assert.equal(calls.length, 2, "second lookup comes from the cache");
});

test("hits outside the Armenia bounding box are cached as misses", async () => {
  answers["Batumi, Armenia"] = row(41.65, 41.64, "city");
  assert.equal(await G._query("Batumi, Armenia"), null);
  assert.deepEqual([...G._load()], [["Batumi, Armenia", null]]);
});

test("a failed request is not cached", async () => {
  const file = fresh();
  assert.equal(await G._query("Down, Armenia"), null);
  assert.equal(G._load().has("Down, Armenia"), false);
  assert.throws(() => readFileSync(file));
});

test("geocode relaxes the query: address, street, district, city", async () => {
  answers["Aivazovsky 5, Yerevan, Armenia"] = [];
  answers["Aivazovsky, Yerevan, Armenia"] = [];
  answers["Arabkir, Yerevan, Armenia"] = row(40.2, 44.5, "suburb");
  assert.deepEqual(await G.geocode("Aivazovsky 5", "Yerevan", "Arabkir"), { lat: 40.2, lng: 44.5, precision: "district", query: "Arabkir, Yerevan, Armenia", area_fallback: false });
  assert.deepEqual(calls.map((c) => c.split("&")[0]!.slice(G.ENDPOINT.length + 3)), ["Aivazovsky 5, Yerevan, Armenia", "Aivazovsky, Yerevan, Armenia", "Arabkir, Yerevan, Armenia"]);
});

test("an address query that only matched an area is reported as district with area_fallback", async () => {
  answers["Aivazovsky 5, Yerevan, Armenia"] = row(40.2, 44.5, "suburb");
  assert.deepEqual(await G.geocode("Aivazovsky 5", "Yerevan"), { lat: 40.2, lng: 44.5, precision: "district", query: "Aivazovsky 5, Yerevan, Armenia", area_fallback: true });
  answers["Gyumri, Armenia"] = row(40.8, 43.8, "city");
  assert.equal((await G.geocode(null, "Gyumri"))!.precision, "city");
  assert.equal((await G.geocode(null, "Gyumri"))!.area_fallback, false);
});

test("Armenian-script and comma-separated addresses add their own attempts", async () => {
  await G.geocode("  Արաբկիր   12, Երևան ", "Yerevan", null);
  assert.deepEqual(calls.map((c) => c.split("&")[0]!.slice(G.ENDPOINT.length + 3)), [
    "Արաբկիր 12, Երևան", "Արաբկիր 12, Երևան, Yerevan, Armenia", "Արաբկիր 12, Yerevan, Armenia", "Արաբկիր, Yerevan, Armenia", "Yerevan, Armenia",
  ]);
});

test("accept rejects wrong matches and the next attempt is tried", async () => {
  answers["Aivazovsky 5, Yerevan, Armenia"] = row(40.2, 44.5, "house");
  answers["Aivazovsky, Yerevan, Armenia"] = row(40.3, 44.6, "road");
  const hit = await G.geocode("Aivazovsky 5", "Yerevan", null, { accept: (h) => h.lat > 40.25 });
  assert.equal(hit?.query, "Aivazovsky, Yerevan, Armenia");
  assert.equal(hit?.precision, "street");
  assert.equal(G.geocodeDisplay(hit!), "shown road");
  assert.equal(G.geocodeDisplay({}), null);
});

test("nothing to look up gives null without a request", async () => {
  assert.equal(await G.geocode(null, null, null), null);
  assert.equal(await G.geocode("  ", "", ""), null);
  assert.deepEqual(calls, []);
});

test("the committed cache re-serialises to the same bytes", () => {
  const raw = readFileSync(join(here, ".geocode_cache.json"), "utf8");
  assert.equal(pyDumps(new Map(Object.entries(JSON.parse(raw))), { ensureAscii: false, indent: 0 }), raw);
});

test("queries already in the committed cache never reach the network", async () => {
  G.paths.cache = join(here, ".geocode_cache.json");
  G._reset();
  const before = readFileSync(G.paths.cache, "utf8");
  const hit = await G.geocode("Առինջ", "Yerevan");
  assert.deepEqual(hit, { lat: 40.222455, lng: 44.5727966, precision: "district", query: "Առինջ, Yerevan, Armenia", area_fallback: true });
  assert.equal(calls.length, 1, "only the uncached Armenian-script query was tried");
  assert.equal(G.geocodeDisplay(hit!), "Avan-Arinj 1st micro, Avan, Yerevan, 0022, Armenia");
  assert.equal(readFileSync(G.paths.cache, "utf8"), before);
});

test("Nominatim requests are spaced by at least 1.1 s", async () => {
  const { INTERVALS } = await import("../fetch.ts");
  assert.ok((INTERVALS[G.NOMINATIM_HOST] ?? 0) >= 1.1);
});

test("nominatimTurn runs tasks one at a time, in order, even after a failure", async () => {
  const log: string[] = [];
  const task = (name: string, ms: number, fail = false) => () => new Promise<string>((resolve, reject) => {
    log.push(`start ${name}`);
    setTimeout(() => { log.push(`end ${name}`); fail ? reject(new Error(name)) : resolve(name); }, ms);
  });
  const results = await Promise.allSettled([G.nominatimTurn(task("a", 20)), G.nominatimTurn(task("b", 1, true)), G.nominatimTurn(task("c", 1))]);
  assert.deepEqual(log, ["start a", "end a", "start b", "end b", "start c", "end c"]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
});
