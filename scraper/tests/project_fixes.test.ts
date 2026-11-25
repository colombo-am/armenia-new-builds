import assert from "node:assert/strict";
import { test } from "node:test";
import * as F from "../project_fixes.ts";

const base = (): F.Project => ({
  id: "z", developer: "D", social: { fb: "a" }, phones: ["+374 (91) 123-456", "077 111 222"], images: ["i1", "i2"],
  sources: [{ name: "a", url: "u1" }, { name: "b", url: "u2" }, { name: "c" }], source_url: "u1", floors: [1, 2], x: 5,
});

test("set merges dicts, replaces other values; unset empties lists and nulls the rest", () => {
  const p = base();
  F.fixProject(p, { set: { developer: "E", social: { ig: "b" }, new: { k: 1 }, x: { m: 2 } }, unset: ["floors", "x", "nokey"], why: "w", checked: "c" });
  assert.equal(p["developer"], "E");
  assert.deepEqual(p["social"], { fb: "a", ig: "b" });
  assert.deepEqual(p["new"], { k: 1 });
  assert.deepEqual(p["floors"], []);
  assert.equal(p["x"], null);
  assert.equal(p["nokey"], null);
  assert.deepEqual(p["data_fix"], { why: "w", checked: "c" });
});

test("remove_* filters images, phones (by last 8 digits) and sources, and re-points source_url", () => {
  const p = base();
  F.fixProject(p, { remove_images: ["i1"], remove_phones: ["091123456", "x"], remove_sources: ["u1"],
    add_sources: [{ name: "n", url: "u2" }, { name: "m", url: "u9" }, { name: "nourl" }] });
  assert.deepEqual(p["images"], ["i2"]);
  assert.deepEqual(p["phones"], ["077 111 222"]);
  assert.deepEqual(p["sources"], [{ name: "b", url: "u2" }, { name: "c" }, { name: "m", url: "u9" }]);
  assert.equal(p["source_url"], "u2");
  assert.deepEqual(p["data_fix"], {});
});

test("unverified is recorded and an empty fix still stamps data_fix", () => {
  const p = base();
  F.fixProject(p, { unverified: { reference: "r" } });
  assert.deepEqual(p["unverified"], { reference: "r" });
  const q = base();
  F.fixProject(q, {});
  assert.deepEqual(q["data_fix"], {});
  assert.equal(q["sources"].length, 3);
});

test("apply drops removed projects, also through merged ids, and keeps the rest", () => {
  const fixes: F.Fixes = { a: { remove: true }, b: { set: { developer: "B" }, why: "w" }, c: {} };
  const kept = F.apply([{ id: "a" }, { id: "b" }, { id: "x", merged_ids: ["a"] }, { id: "y", merged_ids: ["b"] }, { id: "c" }, { id: "n" }], { fixes });
  assert.deepEqual(kept.map((p) => p["id"]), ["b", "y", "c", "n"]);
  assert.equal(kept[0]!["developer"], "B");
  assert.deepEqual(kept[2]!["data_fix"], undefined, "an empty fix object counts as no fix");
});

test("first_source skips entries without a url", () => {
  assert.equal(F.firstSource({}), null);
  assert.equal(F.firstSource({ sources: [{ url: null }, { url: "a" }] }), "a");
  assert.equal(F.firstSource({ sources: null }), null);
});

test("the committed fixes load", () => {
  assert.ok(Object.keys(F.load()).length > 0);
});
