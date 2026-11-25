import assert from "node:assert/strict";
import { test } from "node:test";
import * as P from "../price_audit.ts";

const RATE = 360.549336;
const obs = (source: string, usd: number | null = null, amd: number | null = null) => P.observation(source, { usd, amd })!;
const project = (...price_obs: P.Obs[]): P.Project => ({ id: "s", price_obs });

test("num reads numbers and loose strings", () => {
  assert.equal(P.num(null), null);
  assert.equal(P.num(true), null);
  assert.equal(P.num(0), null);
  assert.equal(P.num(-3), null);
  assert.equal(P.num(5.5), 5.5);
  assert.equal(P.num("1 200,5 $"), 12005);
  assert.equal(P.num("$ 489"), 489);
  assert.equal(P.num("12.3.4"), 12.3);
  assert.equal(P.num("3."), 3);
  assert.equal(P.num("abc"), null);
  assert.equal(P.num("0.0"), null);
  assert.equal(P.num("1\t000"), null);
});

test("observation needs a positive figure", () => {
  assert.equal(P.observation("a.am"), null);
  assert.deepEqual(P.observation("a.am", { usd: "1 500", raw: "r" }), { source: "a.am", kind: "m2", usd: 1500, amd: null, raw: "r" });
});

test("implied observation divides total by area and guesses the currency", () => {
  assert.deepEqual(P.impliedObservation("x", 90000, 60, "USD"), { source: "x", kind: "implied", usd: 1500, amd: null, raw: null });
  assert.equal(P.impliedObservation("x", 90000, 10, "USD"), null);
  assert.equal(P.impliedObservation("x", 90000, 1001, "USD"), null);
  assert.deepEqual(P.impliedObservation("x", "40 000 000", 55, null), { source: "x", kind: "implied", usd: null, amd: 727272.7272727273, raw: null });
  assert.equal(P.impliedObservation("x", 90000, 60, "usd")!.usd, 1500);
});

test("consensus clusters sources that agree and flags the outlier", () => {
  const p = project(obs("myhome.am", 1000), obs("redgroup.am", 1050), obs("dev.am", 2000));
  P.reconcile(p, RATE);
  assert.equal(p["usd_m2_min"], 1000);
  assert.equal(p["amd_m2_min"], 361000);
  assert.equal(p["price_confidence"], "high");
  assert.deepEqual(p["price_flags"], ["dev.am: $2000/m² disagrees with consensus $1000"]);
  assert.deepEqual(p["price_obs"].map((o: P.Obs) => o["used"]), [true, true, false]);
});

test("a lone cheap figure against a dearer one gives low confidence", () => {
  const p = project(obs("a.am", 489), obs("b.am", 1000));
  P.reconcile(p, RATE);
  assert.equal(p["usd_m2_min"], 489);
  assert.equal(p["amd_m2_min"], 176000);
  assert.equal(p["price_confidence"], "low");
});

test("a contradictory USD/AMD pair resolves to the figure other sources support", () => {
  const p = project(obs("a.am", 1000, 900000), obs("b.am", 1000));
  P.reconcile(p, RATE);
  assert.deepEqual(p["price_obs"][0]["flags"], ["USD 1000 and AMD 900000 disagree (implied rate 900)", "resolved to $1000/m² (matches other sources)"]);
  assert.equal(p["amd_m2_min"], 900000);
  assert.equal(p["price_confidence"], "high");
});

test("a pair with one plausible side keeps it", () => {
  const p = project(obs("a.am", 5000, 90000));
  P.reconcile(p, RATE);
  assert.equal(p["usd_m2_min"], 5000);
  assert.equal(p["price_confidence"], "medium");
});

test("implausible figures are rejected and nothing is guessed", () => {
  const p = project(obs("a.am", null, 3600000), obs("b.am", 12000));
  P.reconcile(p, RATE);
  assert.equal(p["usd_m2_min"], null);
  assert.equal(p["price_confidence"], "rejected");
  const empty = project();
  P.reconcile(empty, RATE);
  assert.equal(empty["price_confidence"], "none");
  assert.deepEqual(empty["price_flags"], []);
});

test("a 'thousands of AMD' slip is rescued", () => {
  const p = project(obs("a.am", 489));
  P.reconcile(p, RATE);
  assert.equal(p["usd_m2_min"], 489);
  const q = project(obs("a.am", 200));
  P.reconcile(q, RATE);
  assert.equal(q["usd_m2_min"], 555);
  assert.deepEqual(q["price_obs"][0]["flags"], ["200 looks like thousands of AMD"]);
});

test("the maximum follows the minimum unless a wider range was known", () => {
  const p = project(obs("x.am", 1000));
  Object.assign(p, { usd_m2_max: 500, amd_m2_max: 1 });
  P.reconcile(p, RATE);
  assert.equal(p["usd_m2_max"], 1000);
  const q = project(obs("x.am", 1000));
  Object.assign(q, { usd_m2_max: 1500, amd_m2_max: 2 });
  P.reconcile(q, RATE);
  assert.equal(q["usd_m2_max"], 1500);
});

test("weights and families", () => {
  assert.deepEqual([P.weight("myhome.am"), P.weight("zz"), P.weight("constructor")], [3, 2.5, 2.5]);
  assert.equal(P.family("redinvest.am"), "redgroup.am");
  assert.equal(P.family("constructor"), "constructor");
});
