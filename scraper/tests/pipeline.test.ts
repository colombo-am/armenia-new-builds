import assert from "node:assert/strict";
import { test } from "node:test";
import * as pipeline from "../pipeline.ts";
import { clock } from "../pycompat.ts";

const proj = (title: string, urls: string[], extra: Record<string, unknown> = {}) =>
  ({ id: title.toLowerCase(), title, lat: 40.18, lng: 44.51, sources: urls.map((url) => ({ url })), ...extra });

test("index keys projects by every source url, first project wins", () => {
  const a = proj("A", ["u1", "u2"]);
  const b = proj("B", ["u2", "u3"]);
  const idx = pipeline._index([a, b, { sources: [{ name: "x" }, { url: "" }] }]);
  assert.deepEqual([...idx.keys()], ["u1", "u2", "u3"]);
  assert.equal(idx.get("u2"), a);
});

test("haversine measures metres between two pins", () => {
  const d = pipeline.haversineM({ lat: 40.0, lng: 44.0 }, { lat: 40.0, lng: 44.001 });
  assert.ok(Math.abs(d - 85.2) < 0.5, String(d));
  assert.equal(pipeline.haversineM({ lat: 1, lng: 2 }, { lat: 1, lng: 2 }), 0);
});

test("diff lists added and removed projects, matching renamed ones by source url", () => {
  const old = [proj("Old name", ["u1"]), proj("Gone", ["u2"]), proj("Merged", ["u3"])];
  const current = [proj("New name", ["u1"]), proj("Fresh", ["u9"]), proj("Target", ["u3", "u4"])];
  const d = pipeline.diff(old, current);
  assert.deepEqual([d.old_count, d.new_count], [3, 3]);
  assert.deepEqual(d.added, ["Fresh"]);
  assert.deepEqual(d.removed, ["Gone"]);
  assert.deepEqual([d.price, d.stage, d.moved, d.grade], [[], [], [], []]);
});

test("diff reports price jumps of 10 percent or more, rounded to one decimal", () => {
  const old = [proj("A", ["a"], { usd_m2_min: 1000 }), proj("B", ["b"], { usd_m2_min: 1000 }), proj("C", ["c"], { usd_m2_min: 1000 })];
  const current = [proj("A", ["a"], { usd_m2_min: 1100 }), proj("B", ["b"], { usd_m2_min: 1099 }), proj("C", ["c"], { usd_m2_min: 700 })];
  assert.deepEqual(pipeline.diff(old, current).price, [
    { title: "A", from: 1000, to: 1100, pct: 10 },
    { title: "C", from: 1000, to: 700, pct: -30 },
  ]);
  const odd = pipeline.diff([proj("A", ["a"], { usd_m2_min: 900 })], [proj("A", ["a"], { usd_m2_min: 1000 })]);
  assert.equal(odd.price[0]!.pct, 11.1);
});

test("diff reports a price that appeared or vanished with a null percentage", () => {
  const old = [proj("A", ["a"]), proj("B", ["b"], { usd_m2_min: 500 }), proj("C", ["c"], { usd_m2_min: 0 })];
  const current = [proj("A", ["a"], { usd_m2_min: 900 }), proj("B", ["b"]), proj("C", ["c"])];
  assert.deepEqual(pipeline.diff(old, current).price, [
    { title: "A", from: null, to: 900, pct: null },
    { title: "B", from: 500, to: null, pct: null },
  ]);
});

test("diff reports stage changes, treating a missing stage as null", () => {
  const old = [proj("A", ["a"], { stage: "in progress" }), proj("B", ["b"]), proj("C", ["c"], { stage: "finished" })];
  const current = [proj("A", ["a"], { stage: "finished" }), proj("B", ["b"], { stage: null }), proj("C", ["c"], { stage: "finished" })];
  assert.deepEqual(pipeline.diff(old, current).stage, [{ title: "A", from: "in progress", to: "finished" }]);
});

test("diff reports pins that moved 150 m or more", () => {
  const old = [proj("A", ["a"]), proj("B", ["b"])];
  const current = [proj("A", ["a"], { lat: 40.18 + 0.0015 }), proj("B", ["b"], { lat: 40.18 + 0.0005 })];
  const moved = pipeline.diff(old, current).moved;
  assert.deepEqual(moved, [{ title: "A", metres: 167 }]);
});

test("diff reports each developer grade change once", () => {
  const old = [1, 2, 3].map((i) => proj(`P${i}`, [`u${i}`], { developer_group: i < 3 ? "Dev" : "Other", developer_rep: { grade: "B" } }));
  const current = [1, 2, 3].map((i) => proj(`P${i}`, [`u${i}`], { developer_group: i < 3 ? "Dev" : "Other", developer_rep: { grade: i < 3 ? "C" : "B" } }));
  assert.deepEqual(pipeline.diff(old, current).grade, [{ developer: "Dev", from: "B", to: "C" }]);
});

test("diff counts a removed project whose url survives on another record as merged, not removed", () => {
  const old = [proj("A", ["a", "shared"]), proj("B", ["b", "shared"])];
  const current = [proj("A", ["a", "shared"])];
  assert.deepEqual(pipeline.diff(old, current).removed, []);
});

test("batches deal items round-robin and give nothing for an empty queue", () => {
  assert.deepEqual(pipeline._batches([1, 2, 3, 4, 5], 2), [[1, 3, 5], [2, 4]]);
  assert.deepEqual(pipeline._batches([1], 3), [[1], [], []]);
  assert.deepEqual(pipeline._batches([], 3), []);
});

const priced = (extra: Record<string, unknown>) =>
  ({ id: "p", title: "P", developer_group: "Dev", sources: [{ url: "u" }, { name: "no url" }], ...extra });

test("audit prices queues conflicts, low confidence and large discounts that are not yet verified", () => {
  const items = pipeline.auditPrices([
    priced({ id: "a", price_flags: ["sources disagree: 10%"] }),
    priced({ id: "b", price_confidence: "rejected" }),
    priced({ id: "c", discount_pct: -40 }),
    priced({ id: "d", discount_pct: 34.9, price_flags: ["fine"] }),
    priced({ id: "e", discount_pct: 50, price_verification: { verdict: "confirmed" } }),
    priced({ id: "f", price_flags: ["price ignored"], price_confidence: "low", price_obs: [{ source: "s", usd: 1, extra: 2 }] }),
  ]);
  assert.deepEqual(items.map((i) => i.id), ["a", "b", "c", "f"]);
  assert.deepEqual(items[2]!.reasons, ["-40.0% vs local median"]);
  assert.deepEqual(items[3]!.reasons, ["source conflict", "low confidence"]);
  assert.deepEqual(items[3]!.observations, [{ source: "s", kind: null, usd: 1, amd: null, raw: null, usd_m2: null }]);
  assert.deepEqual(items[0]!.source_urls, ["u"]);
  assert.equal(items[0]!.district, null);
});

test("audit locations skips hand-checked pins and explains the rest", () => {
  const items = pipeline.auditLocations([
    priced({ id: "a", lat: 1, lng: 2, location_check: { verdict: "correct" }, geo_precision: "city" }),
    priced({ id: "b", lat: 1, lng: 2, geo_precision: "district" }),
    priced({ id: "c", lat: 1, lng: 2, geo_precision: "exact", geo_spread_m: 301 }),
    priced({ id: "d", lat: 1, lng: 2, geo_spread_m: 300, location_note: "location uncertain: two streets" }),
    priced({ id: "e", lat: 1, lng: 2, geo_precision: "address", location_note: "fine" }),
  ]);
  assert.deepEqual(items.map((i) => [i.id, i.why]), [
    ["b", ["approximate (district)"]],
    ["c", ["sources disagree by 301 m"]],
    ["d", ["location uncertain: two streets"]],
  ]);
});

test("audit stages queues unknown and overdue projects unless already checked", (t) => {
  t.mock.method(clock, "now", () => new Date(2026, 10, 8));
  const items = pipeline.auditStages([
    priced({ id: "a", lat: 1, lng: 2, stage: "unknown" }),
    priced({ id: "b", lat: 1, lng: 2, stage: "in progress", completion: "2026-06" }),
    priced({ id: "c", lat: 1, lng: 2, stage: "in progress", completion: "2027-Q1" }),
    priced({ id: "d", lat: 1, lng: 2, stage: "just started" }),
    priced({ id: "e", lat: 1, lng: 2, stage: "unknown", stage_check: { confidence: "high" } }),
    priced({ id: "f", lat: 1, lng: 2, stage: "in progress", completion: "2026-01", stage_check: { confidence: "high" } }),
    priced({ id: "g", lat: 1, lng: 2, stage: "finished", completion: "2020" }),
  ]);
  assert.deepEqual(items.map((i) => [i.id, i.reason]), [
    ["a", "unknown stage"],
    ["b", "past completion date but not finished"],
    ["f", "past completion date but not finished"],
  ]);
});

test("audit reputation groups by developer and flags missing or low-confidence research", () => {
  const dev = (group: string, extra: Record<string, unknown>) => priced({ developer_group: group, ...extra });
  const items = pipeline.auditReputation([
    dev("Alpha", { title: "A1", developer: "Alpha LLC", stage: "finished", developer_rep: { data: "limited" } }),
    dev("Alpha", { title: "A2", developer: "Alpha", stage: "finished", website: "https://a.am" }),
    dev("Beta", { title: "B1", developer_rep: { data: "full", research: { confidence: "low" } } }),
    dev("Gamma", { title: "G1", developer_rep: { data: "full", research: { confidence: "high" } } }),
    dev("Unknown developer", { title: "U" }),
    dev("X (developer n/a)", { title: "N" }),
    dev("", { title: "E" }),
  ]);
  assert.deepEqual(items.map((i) => i.developer), ["Alpha", "Beta", ""]);
  assert.deepEqual(items[0], {
    developer: "Alpha", name_variants: ["Alpha", "Alpha LLC"], projects: 2, stages: new Map([["finished", 2]]),
    website: "https://a.am", sample_projects: ["A1", "A2"], reason: "no research",
  });
  assert.equal(items[1]!.reason, "low-confidence research");
  assert.equal(items[1]!.website, null);
});
