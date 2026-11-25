import assert from "node:assert/strict";
import { test } from "node:test";
import * as L from "../link_fixes.ts";

const fixes: L.Fixes = { u: { url: "v" }, d: { drop: true }, s: { projects: { p1: "w", p2: null }, why: "per project" } };

test("a replacement is used wherever the old URL appears and drops remove whole entries", () => {
  const stats: L.Stats = new Map();
  const out = L.apply(["u", "d", "e", { url: "d" }, { url: "u" }, { k: "d", j: "u" }, 5, null], { fixes, stats });
  assert.deepEqual(out, ["v", "e", { url: "v" }, { k: null, j: "v" }, 5, null]);
  assert.equal(stats.get("dropped"), 3);
  assert.equal(stats.get("replaced"), 3);
});

test("nested containers are rewritten in place", () => {
  const node = { a: ["d"], b: { c: "u" } };
  assert.equal(L.apply(node, { fixes }), node);
  assert.deepEqual(node, { a: [], b: { c: "v" } });
  assert.equal(L.apply("u", { fixes }), "u");
  assert.equal(L.apply(null, { fixes }), null);
});

test("a link record with a dropped url leaves a list but is only emptied when it is a field", () => {
  const projects = [{ id: "p3", source_url: "d", url: "d" }];
  L.apply(projects, { fixes });
  assert.equal(projects.length, 0, "a list entry with a dropped url goes");
  const holder = { project: { id: "p3", url: "d" } };
  L.apply(holder, { fixes });
  assert.deepEqual(holder, { project: { id: "p3", url: null } });
});

test("per-project fixes apply before the global ones", () => {
  const projects = [
    { id: "p1", images: ["s", "x"], website: "s" },
    { id: "p2", images: ["s", "x"], website: "s" },
    { id: "p3", images: ["s"], website: "u" },
  ];
  const stats: L.Stats = new Map();
  L.applyToProjects(projects, { fixes, stats });
  assert.deepEqual(projects[0], { id: "p1", images: ["w", "x"], website: "w" });
  assert.deepEqual(projects[1], { id: "p2", images: ["x"], website: null });
  assert.deepEqual(projects[2], { id: "p3", images: ["s"], website: "v" });
  assert.equal(stats.get("dropped"), 2);
});

test("the committed fixes load and leave a plain value alone", () => {
  const all = L.load();
  assert.ok(Object.keys(all).length > 0);
  assert.equal(L.apply("https://example.invalid/none"), "https://example.invalid/none");
  assert.deepEqual(L.load(), all);
});

test("a url named like an object prototype member is not a fix", () => {
  assert.deepEqual(L.apply(["constructor", "__proto__"], { fixes }), ["constructor", "__proto__"]);
});
