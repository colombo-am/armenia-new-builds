import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { client } from "../fetch.ts";
import * as A from "../geo_audit.ts";
import { pyDumps } from "../pycompat.ts";

const real = client.request;
const here = new URL("..", import.meta.url).pathname;
const lower = (s: string) => s.toLowerCase();
let calls: string[] = [];
let answer: unknown = {};

function fresh(): void {
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  A.paths.reverse = join(dir, "reverse.json");
  A.paths.street = join(dir, "street.json");
  A._reset();
}

beforeEach(() => {
  calls = [];
  answer = {};
  client.request = async (url) => {
    calls.push(url);
    return JSON.stringify(answer);
  };
  fresh();
});

test("haversine: metres between two points", () => {
  assert.ok(Math.abs(A._haversine({ lat: 40.18, lng: 44.51 }, { lat: 40.19, lng: 44.51 }) - 1111.949266445518) < 1e-9);
  assert.equal(A._haversine({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }), 0);
});

test("pySum is Python's compensated float sum", () => {
  assert.equal(A.pySum(Array(10).fill(0.1)), 1.0);
  assert.equal(A.pySum([0.1, 0.2, 0.3]), 0.6);
  assert.equal(A.pySum([]), 0);
});

test("location_consensus: heaviest cluster wins, copies count once, outliers listed", () => {
  const obs = [
    { source: "myhome.am", lat: 40.18, lng: 44.51 }, { source: "dignisi.am", lat: 40.1801, lng: 44.5101 },
    { source: "ac-box.com", lat: 40.3, lng: 44.7 }, { source: "x.am", lat: 40.18, lng: 44.51 }, { source: "foo", lat: 50, lng: 44.5 },
  ];
  assert.deepEqual(A.locationConsensus(obs), { lat: 40.180025, lng: 44.510025, spread_m: 20932, support: ["myhome.am", "dignisi.am"], outliers: ["ac-box.com"] });
});

test("location_consensus: nothing usable gives null; a lone point is its own consensus", () => {
  assert.equal(A.locationConsensus([]), null);
  assert.equal(A.locationConsensus([{ source: "a", lat: 10, lng: 10 }]), null);
  assert.deepEqual(A.locationConsensus([{ source: "geoln.com", lat: 40.1, lng: 44.5 }]), { lat: 40.1, lng: 44.5, spread_m: 0, support: ["geoln.com"], outliers: [] });
});

test("location_consensus: unknown developer sites weigh 3 and beat an aggregator pair of weight 2", () => {
  const r = A.locationConsensus([
    { source: "dev.am", lat: 40.1, lng: 44.5 }, { source: "dignisi.am", lat: 40.2, lng: 44.6 }, { source: "ac-box.com", lat: 40.2002, lng: 44.6002 },
  ])!;
  assert.deepEqual(r.support, ["dev.am"]);
});

test("street_tokens: transliterated words of four or more letters, stop words and numbers dropped", () => {
  assert.deepEqual([...A.streetTokens("Hrachya Acharyan 53, Khorenatsi street, Yerevan", lower)].sort(), ["achari", "hrachi", "korena"]);
  assert.deepEqual([...A.streetTokens("", lower)], []);
});

test("street_matches: true/false when both sides have tokens, null when unknown", () => {
  assert.equal(A.streetMatches("Acharyan 53", { road: "Hrachya Acharyan street", suburb: null }, lower), true);
  assert.equal(A.streetMatches("Acharyan 53", { road: "Tumanyan", suburb: null }, lower), false);
  assert.equal(A.streetMatches("Acharyan 53", {}, lower), null);
  assert.equal(A.streetMatches("Acharyan 53", null, lower), null);
  assert.equal(A.streetMatches("12", { road: "x" }, lower), null);
  assert.equal(A.streetMatches("Yerevan street", { road: "Tumanyan" }, lower), null);
});

test("street_name: the chunk with a house number or street word, not a district or town", () => {
  assert.equal(A._streetName("Hrachya Acharyan 53, Yerevan"), "Hrachya Acharyan");
  assert.equal(A._streetName("Between Mashtots ave and Koryun st, Kentron"), "Mashtots and Koryun");
  assert.equal(A._streetName("Arabkir, Yerevan"), null);
  assert.equal(A._streetName("12 Nalbandyan street (near the park)"), "Nalbandyan");
  assert.equal(A._streetName("Աբովյան փողոց 5, Երևան"), "Աբովյան");
  assert.equal(A._streetName("Abovyan, Kotayk"), null);
  assert.equal(A._streetName("Zard residential complex"), null);
  assert.equal(A._streetName(null), null);
});

test("reverse: key with five decimals, parsed address, cache written like json.dumps", async () => {
  answer = { address: { pedestrian: "Mall alley", quarter: "Kentron", town: "Yerevan" }, display_name: "Mall alley, Kentron" };
  assert.deepEqual(await A.reverse(40.1776, 44.5126), { road: "Mall alley", suburb: "Kentron", city: "Yerevan", display: "Mall alley, Kentron" });
  assert.deepEqual(calls, ["https://nominatim.openstreetmap.org/reverse?lat=40.1776&lon=44.5126&format=jsonv2&zoom=17&addressdetails=1"]);
  assert.equal(readFileSync(A.paths.reverse, "utf8"), '{"40.17760,44.51260": {"road": "Mall alley", "suburb": "Kentron", "city": "Yerevan", "display": "Mall alley, Kentron"}}');
  await A.reverse(40.1776, 44.5126);
  assert.equal(calls.length, 1);
});

test("reverse: a failed request returns null and is not cached", async () => {
  client.request = async () => {
    throw new Error("network");
  };
  assert.equal(await A.reverse(40.1, 44.5), null);
  assert.throws(() => readFileSync(A.paths.reverse));
});

test("the committed caches re-serialise to the same bytes", () => {
  const reverse = readFileSync(join(here, ".reverse_cache.json"), "utf8");
  assert.equal(pyDumps(new Map(Object.entries(JSON.parse(reverse))), { ensureAscii: false }), reverse);
  const street = readFileSync(join(here, ".street_cache.json"), "utf8");
  assert.equal(pyDumps(new Map(Object.entries(JSON.parse(street)))), street);
  const audit = readFileSync(join(here, "location_audit.json"), "utf8");
  assert.equal(pyDumps(JSON.parse(audit), { ensureAscii: false, indent: 1 }), audit);
});

test("every committed reverse-cache key is rebuilt from its own coordinates and answered offline", async () => {
  A.paths.reverse = join(here, ".reverse_cache.json");
  A._reset();
  client.request = async (url) => {
    calls.push(url);
    throw new Error("network");
  };
  const keys = Object.keys(JSON.parse(readFileSync(A.paths.reverse, "utf8")));
  assert.ok(keys.length > 100);
  for (const key of keys) {
    const [lat, lng] = key.split(",").map(Number) as [number, number];
    assert.ok(await A.reverse(lat, lng), key);
  }
  assert.deepEqual(calls, []);
});

test("nominatim lines: LineString, MultiLineString and Point geometries become (lat, lng) polylines, cached", async () => {
  answer = [
    { geojson: { type: "LineString", coordinates: [[44.5, 40.1], [44.6, 40.2]] } },
    { geojson: { type: "MultiLineString", coordinates: [[[44.7, 40.3]], [[44.8, 40.4], [44.9, 40.5]]] } },
    { geojson: { type: "Point", coordinates: [45, 41] } },
    { geojson: { type: "Polygon", coordinates: [] } },
    {},
  ];
  const lines = await A._nominatimLines("Gyurjyan, Yerevan, Armenia");
  assert.deepEqual(lines, [[[40.1, 44.5], [40.2, 44.6]], [[40.3, 44.7]], [[40.4, 44.8], [40.5, 44.9]], [[41, 45]]]);
  assert.match(calls[0]!, /\?q=Gyurjyan%2C\+Yerevan%2C\+Armenia&format=jsonv2&countrycodes=am&limit=5&polygon_geojson=1&polygon_threshold=5e-05$/);
  assert.equal(readFileSync(A.paths.street, "utf8"), '{"Gyurjyan, Yerevan, Armenia": [[[40.1, 44.5], [40.2, 44.6]], [[40.3, 44.7]], [[40.4, 44.8], [40.5, 44.9]], [[41, 45]]]}');
  await A._nominatimLines("Gyurjyan, Yerevan, Armenia");
  assert.equal(calls.length, 1);
});

test("distance_to_street: nearest vertex or quarter-point of the street's polyline", async () => {
  answer = [{ geojson: { type: "LineString", coordinates: [[44.5, 40.1], [44.5, 40.102]] } }];
  const [d, name] = await A.distanceToStreet(40.101, 44.5, "Hrachya Acharyan 53", "Yerevan");
  assert.equal(name, "Hrachya Acharyan");
  assert.ok(d !== null && d < 1e-6);
  assert.deepEqual(await A.distanceToStreet(40.1, 44.5, "Arabkir", "Yerevan"), [null, null]);
  answer = [];
  assert.deepEqual(await A.distanceToStreet(40.1, 44.5, "Other street 5", null), [null, "Other"]);
  assert.match(calls.at(-1)!, /\?q=Other%2C\+Armenia&/);
});
