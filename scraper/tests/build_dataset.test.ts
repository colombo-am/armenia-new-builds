/**
 * build_dataset has no pytest file; these cases are the Python implementation's own answers:
 * `build_dataset.gold.json` holds inputs and outputs recorded from build_dataset.py with the day frozen at 2026-11-08.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as D from "../build_dataset.ts";
import { clock } from "../pycompat.ts";

interface Gold { fn: string; args: any[]; out: unknown }
const GOLD: Gold[] = JSON.parse(readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "build_dataset.gold.json"), "utf8"));
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const clone = <T>(v: T): T => structuredClone(v);
const mutated = <P extends object>(p: P, fn: (p: P) => void): P => {
  const copy = clone(p);
  fn(copy);
  return copy;
};

/** Python function name -> what to call, given the recorded arguments. */
const CALLS: Record<string, (...a: any[]) => unknown> = {
  to_usd_amd: (v, c, r) => D.toUsdAmd(v, c, r),
  num: D.num,
  parse_completion: D.parseCompletion,
  start_from_text: (...t) => D.startFromText(...t),
  construction_stage: (p, today) => mutated(p, (x) => D.constructionStage(x, today)),
  translit: D.translit,
  norm_title: D.normTitle,
  latin_name: D.latinName,
  sentence_case_hy: D.sentenceCaseHy,
  house_numbers: (p) => [...D.houseNumbers(p)].sort(),
  humanize: D.humanize,
  registrable_domain: D.registrableDomain,
  netloc: D.netloc,
  infer_developer: D.inferDeveloper,
  clean_company: (n, d) => D.cleanCompany(n, d),
  short_title: D.shortTitle,
  classify_kind: D.classifyKind,
  latinize_names: (p) => mutated(p, D.latinizeNames),
  is_duplicate: D.isDuplicate,
  merge_into: (a, b) => mutated(a, (x) => D.mergeInto(x, clone(b))),
  rooms_from_extra: D.roomsFromExtra,
  from_karucapatoxic: D.fromKarucapatoxic,
  apply_stage_verification: (p, c) => mutated(p, (x) => D.applyStageVerification(x, clone(c))),
  _iso: D.iso,
  status_of: D.statusOf,
  _verified_file_key: D.verifiedFileKey,
  apply_price_verification: (p, v, r) => mutated(p, (x) => D.applyPriceVerification(x, v, r)),
  sanity_check_numbers: (p) => mutated(p, D.sanityCheckNumbers),
  score_completeness: (p) => {
    const x = clone(p);
    D.scoreCompleteness(x);
    return { info_missing: x["info_missing"], info_score: x["info_score"] };
  },
  generic_desc: (t) => D.GENERIC_DESC.test(t),
  dev_key: D.devKey,
  add_benchmarks: (ps) => {
    const x = clone(ps);
    D.addBenchmarks(x);
    return x.map((p: any) => Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith("bench") || k.startsWith("discount"))));
  },
  haversine_m: D.haversineM,
  from_extra: (text, i, rate, withIds) => {
    const dir = mkdtempSync(join(tmpdir(), "bd-"));
    const file = join(dir, "rows.json");
    writeFileSync(file, text);
    const rows = D.loadJson(file);
    const urls = withIds ? new Map(Object.entries({ "https://dignisi.am/p/1": "dignisi-1005", "https://www.alt.am/x": "dignisi-1099", "https://e/1": "etagi-1002" })) : null;
    const max = withIds ? new Map(Object.entries({ dignisi: 1010, etagi: 1001 })) : null;
    return { cand: D.fromExtra(rows[i], i, rate, urls, max), max: max && Object.fromEntries(max) };
  },
};

const realNow = clock.now;
before(() => {
  clock.now = () => new Date(2026, 10, 8, 12);
});
after(() => {
  clock.now = realNow;
});

const groups = Object.entries(Object.groupBy(GOLD, (g) => g.fn)) as [string, Gold[]][];
for (const [fn, cases] of groups) {
  test(`${fn} matches Python on ${cases.length} recorded case(s)`, () => {
    for (const [i, c] of cases.entries()) {
      const call = CALLS[fn];
      assert.ok(call, `no mapping for ${fn}`);
      const actual = plain(call(...clone(c.args)));
      if (fn === "haversine_m") assert.ok(Math.abs((actual as number) - (c.out as number)) < 1e-6, `${fn}#${i}: ${actual} vs ${c.out}`);
      else assert.deepEqual(actual, c.out, `${fn}#${i} ${JSON.stringify(c.args).slice(0, 200)}`);
    }
  });
}

test("to_usd_amd rounds ties to even, like Python's round()", () => {
  assert.deepEqual(D.toUsdAmd(2.5, "USD", 1), [2, 2]);
  assert.deepEqual(D.toUsdAmd(3.5, "USD", 1), [4, 4]);
  assert.deepEqual(D.toUsdAmd(1000, "AMD", 400), [2, 1000]);
  assert.deepEqual(D.toUsdAmd(null, "USD", 400), [null, null]);
});

test("construction_stage uses the frozen day by default", () => {
  const p: D.Project = { completion: "2026-11-08" };
  D.constructionStage(p);
  assert.equal(p["stage"], "finished");
  const q: D.Project = { completion: "2026-11-09" };
  D.constructionStage(q);
  assert.equal(q["stage"], "in progress");
  assert.equal(q["stage_estimated"], true);
});

test("whole floats print with .0 only where the source JSON had a float", () => {
  assert.equal(D.pyStr(35, true), "35.0");
  assert.equal(D.pyStr(35), "35");
  assert.equal(D.pyStr(null), "None");
  assert.equal(D.pyStr(0.1 + 0.2), "0.30000000000000004");
  assert.equal(D.pyComma(1234567, true), "1,234,567.0");
  assert.equal(D.pyComma(1234567.5), "1,234,567.5");
  assert.equal(D.pyComma(999), "999");
});

test("a project keeps its published ID through manual merges", () => {
  const base = { id: "dignisi-1", source: "dignisi" };
  const other = { id: "etagi-5", source: "etagi" };
  assert.equal(D.adoptKnownId(base, other, new Set(["etagi-5"]), [base, other]), true);
  assert.equal(base.id, "etagi-5");
  const kp = { id: "kp-1", source: "karucapatoxic" };
  assert.equal(D.adoptKnownId(kp, { id: "etagi-5" }, new Set(["etagi-5"]), [kp]), false);
  assert.equal(D.adoptKnownId({ id: "a-1" }, { id: "b-1" }, new Set(["a-1", "b-1"]), []), false);
});

test("reassignId numbers above the highest known ID of the prefix", () => {
  const max = new Map([["dignisi", 1010]]);
  const p: D.Project = { id: "dignisi-1", source: "dignisi" };
  D.reassignId(p, max);
  assert.equal(p["id"], "dignisi-1011");
  const q: D.Project = { id: "x", source: "ac-box" };
  D.reassignId(q, max);
  assert.equal(q["id"], "acbox-1001");
  assert.equal(D.ownId({ id: "acbox-5", source: "ac-box" }), true);
  assert.equal(D.ownId({ id: "etagi-5", source: "ac-box" }), false);
});

test("the rate lookup falls back to 385 when the provider is unreachable", async () => {
  const errors = mock.method(console, "error", () => {});
  const fetchMock = mock.method(globalThis, "fetch", async () => {
    throw new Error("offline");
  });
  try {
    assert.deepEqual(await D.rates.amdPerUsd(), [385, "fallback"]);
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
    errors.mock.restore();
  }
});
