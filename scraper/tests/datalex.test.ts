import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as datalex from "../datalex.ts";
import * as fetch from "../fetch.ts";

const searchResponse = (...rows: object[]) => JSON.stringify({ result: { data: rows } });

async function withPaths(cacheDir: string, indexFile: string, fn: () => void | Promise<void>): Promise<void> {
  const saved = { ...datalex.paths };
  datalex.paths.cacheDir = cacheDir;
  datalex.paths.indexFile = indexFile;
  try {
    await fn();
  } finally {
    Object.assign(datalex.paths, saved);
  }
}

test("case_index merges committed file and cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "datalex-"));
  const cache = join(dir, "cache");
  mkdirSync(cache);
  writeFileSync(join(cache, "civil_abc.json"), searchResponse(
    { case_number: "A/1", case_id: 99 }, { case_number: "B/2", case_id: 2 }, { case_number: "C/3" }));
  writeFileSync(join(cache, "payment_x.json"), searchResponse({ case_number: "D/4", case_id: 4 }));
  writeFileSync(join(cache, "broken_y.json"), "{not json");
  const indexFile = join(dir, "datalex_cases.json");
  writeFileSync(indexFile, JSON.stringify({ "A/1": { case_id: 1, tab: "civil" } }));
  await withPaths(cache, indexFile, () => {
    assert.deepEqual(datalex.caseIndex(), {
      "A/1": { case_id: 1, tab: "civil" },
      "B/2": { case_id: 2, tab: "civil" },
      "D/4": { case_id: 4, tab: "payment_order" },
    });
    assert.equal(datalex.saveCaseIndex(), 3);
    assert.ok(readFileSync(indexFile, "utf8").endsWith("}\n"));
    datalex.paths.cacheDir = join(dir, "missing");
    assert.deepEqual(new Set(Object.keys(datalex.caseIndex())), new Set(["A/1", "B/2", "D/4"]));
  });
});

test("case_index without file or cache is empty", async () => {
  const dir = mkdtempSync(join(tmpdir(), "datalex-"));
  await withPaths(join(dir, "missing"), join(dir, "none.json"), () => {
    assert.deepEqual(datalex.caseIndex(), {});
  });
});

test("normalize_org drops quotes, legal forms and punctuation", () => {
  assert.equal(datalex.normalizeOrg("«Կապիտալ Բիլդ» ՍՊԸ"), "ԿԱՊԻՏԱԼ ԲԻԼԴ");
  assert.equal(datalex.normalizeOrg("Capital-Build LLC."), "CAPITAL BUILD");
  assert.equal(datalex.normalizeOrg("ООО &lt;Строй&gt;"), "СТРОЙ");
  assert.equal(datalex.normalizeOrg(null), "");
});

test("find_cases filters by party, fills the cache and is then served from it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "datalex-"));
  let calls = 0;
  t.mock.method(fetch.client, "request", async () => {
    calls++;
    const rows = [
      { case_number: "X/1", case_id: 5, respondant_full_name: "«Capital Build» LLC", claimant_full_name: "A &lt;B&gt;", claim: "debt   x", judge_name: "J", creation_datetime: "2026-01-02 10:00" },
      { case_number: "X/2", case_id: 6, respondant_full_name: "Other", claim: "ՀՎՀՀ 00144692" },
      { case_number: "X/3", case_id: 7, respondant_full_name: "Other", claim: "nothing" },
    ];
    return JSON.stringify({ result: { totalPages: 1, data: rows } });
  });
  await withPaths(join(dir, "c"), join(dir, "i.json"), async () => {
    const out = await datalex.findCases(["Capital Build"], { taxId: "00144692", tabs: ["civil"], maxPages: 2 });
    assert.deepEqual(out.map((c) => [c.case_number, c.role, c.tab]), [["X/1", "respondent", "civil"], ["X/2", "respondent", "civil"]]);
    assert.equal(out[0]!.claimant, "A <B>");
    assert.equal(out[0]!.claim, "debt x");
    assert.equal(out[0]!.filed, "2026-01-02");
    const before = calls;
    await datalex.findCases(["Capital Build"], { tabs: ["civil"] });
    assert.equal(calls, before, "the second run is served from the cache");
    assert.ok(existsSync(join(dir, "c", ".rate.lock")));
  });
});
