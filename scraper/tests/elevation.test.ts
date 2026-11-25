import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { client } from "../fetch.ts";
import * as E from "../elevation.ts";

const real = client.request;
const here = new URL("..", import.meta.url).pathname;
let calls: string[] = [];

beforeEach(() => {
  calls = [];
  client.request = real;
  E.paths.cache = join(mkdtempSync(join(tmpdir(), "elev-")), "cache.json");
  E.DELAYS.retry = 0;
  E.DELAYS.batch = 0;
});

test("cache keys use four decimals, ties to even like Python's format", () => {
  assert.equal(E._key(40.18, 44.5), "40.1800,44.5000");
  assert.equal(E._key(40.03125, 44.12345), "40.0312,44.1234");
  assert.equal(E._key(40.12345678, 44.98765432), "40.1235,44.9877");
});

test("dumpCache writes whole elevations as floats, like json.dumps", () => {
  assert.equal(E.dumpCache(new Map([["40.1000,44.2000", 1331], ["40.1001,44.2001", 12.5]])), '{"40.1000,44.2000": 1331.0, "40.1001,44.2001": 12.5}');
  assert.equal(E.dumpCache(new Map()), "{}");
});

test("the committed cache re-serialises to the same bytes", () => {
  const raw = readFileSync(join(here, ".elevation_cache.json"), "utf8");
  assert.equal(E.dumpCache(new Map(Object.entries(JSON.parse(raw)))), raw);
});

test("every committed project coordinate is answered from the committed cache, offline", async () => {
  E.paths.cache = join(here, ".elevation_cache.json");
  const before = readFileSync(E.paths.cache, "utf8");
  client.request = async (url) => {
    calls.push(url);
    throw new Error("network");
  };
  const projects: { lat: number; lng: number; elevation_m?: number }[] = JSON.parse(readFileSync(join(here, "..", "web", "data", "projects.json"), "utf8")).projects;
  await E.addElevations(projects);
  assert.deepEqual(calls, []);
  assert.ok(projects.length > 0 && projects.every((p) => Number.isInteger(p.elevation_m)));
  assert.equal(readFileSync(E.paths.cache, "utf8"), before);
});

test("missing coordinates are fetched in one batch, cached and rounded", async () => {
  writeFileSync(E.paths.cache, '{"40.1000,44.2000": 1331.0}');
  client.request = async (url) => {
    calls.push(url);
    return JSON.stringify({ elevation: [820.5, 1000.4] });
  };
  const ps: { lat: number; lng: number; elevation_m?: number }[] = [{ lat: 40.1, lng: 44.2 }, { lat: 40.3, lng: 44.4 }, { lat: 40.2, lng: 44.3 }];
  await E.addElevations(ps);
  assert.deepEqual(calls, ["https://api.open-meteo.com/v1/elevation?latitude=40.2000,40.3000&longitude=44.3000,44.4000"]);
  assert.deepEqual(ps.map((p) => p.elevation_m), [1331, 1000, 820]);
  assert.equal(readFileSync(E.paths.cache, "utf8"), '{"40.1000,44.2000": 1331.0, "40.2000,44.3000": 820.5, "40.3000,44.4000": 1000.4}');
});

test("network failures leave the field unset and the cache untouched", async () => {
  writeFileSync(E.paths.cache, '{"40.1000,44.2000": 1331.0}');
  client.request = async (url) => {
    calls.push(url);
    throw new Error("429");
  };
  const ps: { lat: number; lng: number; elevation_m?: number }[] = [{ lat: 40.1, lng: 44.2 }, { lat: 40.3, lng: 44.4 }];
  const errors = console.error;
  console.error = () => {};
  try {
    await E.addElevations(ps);
  } finally {
    console.error = errors;
  }
  assert.equal(calls.length, 4);
  assert.deepEqual(ps.map((p) => p.elevation_m), [1331, undefined]);
  assert.equal(readFileSync(E.paths.cache, "utf8"), '{"40.1000,44.2000": 1331.0}');
});
