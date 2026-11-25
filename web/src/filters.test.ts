import { test } from "node:test";
import assert from "node:assert/strict";

Object.assign(globalThis, { location: { search: "" }, localStorage: { getItem: () => null } });
const { activeFilterKeys, activeFilterCount } = await import("./filters.ts");
type F = Parameters<typeof activeFilterKeys>[0];

const none: F = {
  q: "", region: "", district: "", dev: "", kind: "", status: "", pmin: null, pmax: null, budget: null, year: null,
  deal: false, priced: false, tax: false, inView: false, sort: "deal", info: null, source: "", hideSold: false, precise: false, grade: "", clean: false,
};

test("activeFilterKeys is empty for the pristine state, ignoring search text and sort", () => {
  assert.deepEqual(activeFilterKeys(none), []);
  assert.equal(activeFilterCount({ ...none, q: "kentron", sort: "name" }), 0);
});

test("activeFilterKeys lists every switched-on filter, treating 0 as active", () => {
  const f: F = { ...none, region: "Yerevan", status: "finished", pmax: 0, deal: true, info: 80 };
  assert.deepEqual(activeFilterKeys(f), ["region", "status", "pmax", "info", "deal"]);
  assert.equal(activeFilterCount(f), 5);
});
