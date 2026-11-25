import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as history from "../history.ts";

const proj = (id: string, urls: string[] = [], extra: Record<string, unknown> = {}) => ({ id, sources: urls.map((url) => ({ url })), ...extra });
const tmp = () => mkdtempSync(join(tmpdir(), "history-"));

test("project_row follows FIELDS and tolerates missing values", () => {
  const p = proj("a", [], { usd_m2_min: 1200, usd_m2_max: 1500, stage: "in progress", price_confidence: "verified",
    kind: "Apartments", region: "Yerevan", district: "Arabkir", developer_group: "Dev", developer_rep: { grade: "B" } });
  assert.deepEqual(history.projectRow(p), ["a", 1200, 1500, "in progress", "verified", "Apartments", "Yerevan", "Arabkir", "Dev", "B"]);
  const bare = history.projectRow(proj("b"));
  assert.equal(bare[0], "b");
  assert.deepEqual(bare.slice(1), Array(history.FIELDS.length - 1).fill(null));
});

test("snapshot records date, origin and one row per project", () => {
  const data = { meta: { generated: "2026-11-08", amd_per_usd: 360.5 }, projects: [proj("b"), proj("a")] };
  const snap = history.snapshot(data, "build", { commit: "abc1234" });
  assert.equal(snap.date, "2026-11-08");
  assert.equal(snap.origin, "build");
  assert.equal(snap.commit, "abc1234");
  assert.equal(snap.amd_per_usd, 360.5);
  assert.deepEqual(snap.rows.map((r) => r[0]), ["a", "b"]);
  assert.deepEqual(snap.renamed, {});
});

test("snapshot sorts ids by code point and puts missing ids first", () => {
  const data = { meta: { generated: "d" }, projects: [proj("é"), proj("\u{1F600}"), proj("z"), { sources: [] }] };
  assert.deepEqual(history.snapshot(data, "build").rows.map((r) => r[0]), [null, "z", "é", "\u{1F600}"]);
});

test("renames follow source urls of vanished ids", () => {
  const old = [proj("keep", ["u1"]), proj("merged", ["u2"]), proj("gone", ["u3"])];
  const current = [proj("keep", ["u1"]), proj("target", ["u2", "u4"])];
  assert.deepEqual(history.renames(old, current), { merged: "target" });
});

test("renames ignore ids that still exist", () => {
  const old = [proj("a", ["u1"]), proj("b", ["u2"])];
  const current = [proj("a", ["u1", "u2"]), proj("b", ["u5"])];
  assert.deepEqual(history.renames(old, current), {});
});

test("compose chains renames", () => {
  assert.deepEqual(history.compose({ a: "b" }, { b: "c", x: "y" }), { a: "c", b: "c", x: "y" });
  assert.deepEqual(history.compose({ a: "b" }, { b: "a" }), { b: "a" });
});

test("upsert appends in date order", () => {
  let h: history.History = { fields: history.FIELDS, snapshots: [] };
  h = history.upsert(h, { date: "2026-10-01", renamed: {}, rows: [] });
  h = history.upsert(h, { date: "2026-09-01", renamed: {}, rows: [] });
  assert.deepEqual(h.snapshots.map((s) => s.date), ["2026-09-01", "2026-10-01"]);
});

test("upsert replaces same date and keeps earlier renames", () => {
  let h: history.History = { fields: history.FIELDS, snapshots: [{ date: "2026-11-08", renamed: { a: "b" }, rows: [["a"]] }] };
  h = history.upsert(h, { date: "2026-11-08", renamed: { b: "c" }, rows: [["c"]] });
  assert.equal(h.snapshots.length, 1);
  assert.deepEqual(h.snapshots[0]!.rows, [["c"]]);
  assert.deepEqual(h.snapshots[0]!.renamed, { a: "c", b: "c" });
});

test("upsert rejects a snapshot without a date", () => {
  const h: history.History = { fields: history.FIELDS, snapshots: [] };
  assert.throws(() => history.upsert(h, { date: null, renamed: {}, rows: [] }), /no date/);
});

test("save writes one snapshot per line and load roundtrips", () => {
  const path = join(tmp(), "history.json");
  const h: history.History = { fields: history.FIELDS, snapshots: [
    { date: "2026-09-01", origin: "backfill", renamed: {}, rows: [["a", 1]] },
    { date: "2026-10-01", origin: "build", renamed: { a: "b" }, rows: [["b", 2]] }] };
  history.save(path, h);
  const text = readFileSync(path, "utf8");
  assert.equal(text.split("\n").filter((line) => line.includes('"date"')).length, 2);
  assert.deepEqual(history.load(path), h);
  assert.deepEqual(JSON.parse(text), h);
});

test("save layout is byte-identical to the Python writer", () => {
  const path = join(tmp(), "history.json");
  history.save(path, { fields: history.FIELDS, snapshots: [
    { date: "2026-09-01", origin: "backfill", commit: null, amd_per_usd: 363.47, renamed: { a: "b" }, rows: [["a", 1.5, null, "é", "\u{1F600}"]] }] });
  assert.equal(readFileSync(path, "utf8"),
    '{"fields":["id", "usd_m2_min", "usd_m2_max", "stage", "price_confidence", "kind", "region", "district", "developer", "grade"],"snapshots":[\n' +
    '{"date":"2026-09-01","origin":"backfill","commit":null,"amd_per_usd":363.47,"renamed":{"a":"b"},"rows":[["a",1.5,null,"é","\u{1F600}"]]}\n]}\n');
});

test("load of a missing file gives an empty history", () => {
  assert.deepEqual(history.load(join(tmp(), "none.json")), { fields: history.FIELDS, snapshots: [] });
});

test("load rejects a field list it does not know", () => {
  const path = join(tmp(), "history.json");
  writeFileSync(path, JSON.stringify({ fields: ["id", "other"], snapshots: [] }));
  assert.throws(() => history.load(path), /expected/);
});

test("table_rows flatten snapshots for sqlite", () => {
  const h: history.History = { fields: history.FIELDS, snapshots: [
    { date: "2026-09-01", origin: "backfill", commit: "abc", amd_per_usd: 390.0, renamed: { x: "a" },
      rows: [["a", 1000, 1200, "finished", "verified", "Apartments", "Yerevan", "Kentron", "Dev", "A"]] }] };
  const [snaps, rows, renamed] = history.tableRows(h);
  assert.deepEqual(snaps, [{ date: "2026-09-01", origin: "backfill", commit_sha: "abc", project_count: 1, amd_per_usd: 390.0 }]);
  assert.equal(rows[0]!.project_id, "a");
  assert.equal(rows[0]!.usd_m2_min, 1000);
  assert.equal(rows[0]!.grade, "A");
  assert.deepEqual(renamed, [{ date: "2026-09-01", old_id: "x", new_id: "a" }]);
});

test("table_rows zips short rows like Python and lists renames in sorted order", () => {
  const [, rows, renamed] = history.tableRows({ fields: history.FIELDS, snapshots: [
    { date: "d", renamed: { b: "z", a: "z" }, rows: [["a", 1]] }] });
  assert.deepEqual(rows, [{ date: "d", project_id: "a", usd_m2_min: 1 }]);
  assert.deepEqual(renamed.map((r) => r.old_id), ["a", "b"]);
});
