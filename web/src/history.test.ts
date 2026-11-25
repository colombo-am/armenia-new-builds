import { test } from "node:test";
import assert from "node:assert/strict";
import { changes, PRICE_JUMP } from "./history.ts";

test("changes counts added, removed, merged, price and stage moves", () => {
  const prev = { rows: [
    { id: "a", usd_m2_min: 1000, stage: "in progress" },
    { id: "b", usd_m2_min: 1000 },
    { id: "gone" },
    { id: "old", usd_m2_min: 500 },
  ] };
  const cur = { renamed: { old: "new" }, rows: [
    { id: "a", usd_m2_min: 1000 * (1 + PRICE_JUMP), stage: "finished" },
    { id: "b", usd_m2_min: 1050 },
    { id: "new", usd_m2_min: 500 },
    { id: "fresh" },
  ] };
  assert.deepEqual(changes(prev, cur), { added: 1, removed: 1, merged: 1, price: 1, stage: 1 });
});

test("changes of identical snapshots is all zeros", () => {
  const s = { renamed: {}, rows: [{ id: "a", usd_m2_min: 10, stage: "finished" }] };
  assert.deepEqual(changes(s, s), { added: 0, removed: 0, merged: 0, price: 0, stage: 0 });
});
