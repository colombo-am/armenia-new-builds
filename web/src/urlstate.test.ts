import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHash, buildHash, validField } from "./urlstate.ts";

test("parseHash reads valid state and ignores invalid values", () => {
  const s = parseHash("#p=alluram-617&view=list&cur=AMD&status=finished&grade=Z&pmax=12x&budget=90000&deal=1&tax=yes&bogus=1&sort=name");
  assert.equal(s.p, "alluram-617");
  assert.equal(s.view, "list");
  assert.equal(s.cur, "AMD");
  assert.deepEqual(s.fields, { status: "finished", budget: "90000", deal: "1", sort: "name" });
});

test("parseHash falls back to defaults on empty, garbage or oversized input", () => {
  assert.deepEqual(parseHash(""), { p: null, view: "map", cur: "USD", fields: {} });
  assert.deepEqual(parseHash("#%E0%A4%A"), { p: null, view: "map", cur: "USD", fields: {} });
  assert.equal(parseHash(`#p=${"x".repeat(500)}`).p, null);
  assert.equal(parseHash("#view=sideways").view, "map");
});

test("parseHash keeps legacy #dev= links and decodes names", () => {
  assert.equal(parseHash("#dev=Allur%20Dilijan%20(Shamakhyan%20)").fields.dev, "Allur Dilijan (Shamakhyan )");
});

test("buildHash omits defaults and round-trips through parseHash", () => {
  assert.equal(buildHash({ p: null, view: "map", cur: "USD", fields: { sort: "deal" } }), "");
  const state = { p: "a&b=c", view: "list" as const, cur: "AMD" as const, fields: { q: "kentron #1", pmin: "500", inView: "1", sort: "ppm" } };
  const hash = buildHash(state);
  assert.deepEqual(parseHash(hash), state);
});

test("buildHash drops invalid fields", () => {
  assert.equal(buildHash({ p: null, view: "map", cur: "USD", fields: { grade: "Q", pmax: "-5", deal: "0", q: "  " } }), "");
});

test("validField checks each kind", () => {
  assert.ok(validField("info", "80"));
  assert.ok(!validField("info", "85"));
  assert.ok(validField("region", "Yerevan"));
  assert.ok(!validField("unknown-key", "1"));
});
