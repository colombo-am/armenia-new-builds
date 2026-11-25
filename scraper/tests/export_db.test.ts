import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as exportDb from "../export_db.ts";
import * as history from "../history.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "export-db-"));

const PROJECTS = [
  {
    id: "alpha-1", title: "Alpha", title_am: "Ալֆա", kind: "Apartments", stage: "in progress", stage_estimated: true,
    sold_out: false, region: "Yerevan", district: "Kentron", lat: 40.18, lng: 44.51, usd_m2_min: 1200, usd_m2_max: 1500.5,
    floors: "9", min_area_m2: 40, discount_pct: -12, developer: "Alpha LLC", developer_group: "Alpha",
    developer_rep: { grade: "B", score: 71, data: "full", components: { track_record: 20 }, flags: ["late"],
      research: { role: "developer", court: { total: 3, respondent_by_individuals: 1 }, legal_entities: [{ name_en: "Alpha LLC", tax_id: "1" }],
        notable_cases: [{ case_number: "C-1", tab: "civil" }], verify_links: [{ title: "v", url: "u1", note: "n" }],
        news_issues: [{ title: "n", url: "u2", date: "2026-01-01", summary: "s" }], positives: [{ title: "p", url: "u3", summary: "q" }],
        searched_names: ["Alpha"] } },
    sources: [{ name: "alpha.am", url: "https://alpha.am/x" }, { name: "dir.am", url: "https://dir.am/1", dead: "404" }],
    price_obs: [{ source: "alpha.am", kind: "m2", usd: 1200, usd_m2: 1200, used: true, flags: ["a", "é"] }, { source: "dir.am", used: false, flags: [] }],
    geo_obs: [{ source: "alpha.am", lat: 40.18, lng: 44.51, address: "Main 1" }],
    prices_by_rooms: [{ rooms: "2", area_min: 50.5, usd_from: 60000 }], last_known_prices_by_rooms: [{ rooms: "3" }],
    prices_by_floor: [{ floors: "1-3", usd_m2: 1100 }],
    images: ["i0", "i1"], videos: ["v0"], phones: ["+374"], social: { facebook: "fb", instagram: "" },
    working_hours: [{ days: ["Mo", "Tu"], startTime: "09:00", endTime: "18:00" }],
    price_flags: ["flag"], merged_ids: ["old-1"], description: "Nice flat in Kentron",
    price_verification: { verdict: "confirmed" }, location_check: { verdict: "correct" },
  },
  { id: "beta-2", title: "Beta", kind: "Houses / townhouses", sources: [{ name: "alpha.am", url: "https://alpha.am/y" }] },
];

function fixture() {
  const dir = tmp();
  const paths = { projects: join(dir, "projects.json"), connections: join(dir, "connections.json"), sources: join(dir, "sources.json"), history: join(dir, "history.json") };
  writeFileSync(paths.projects, JSON.stringify({
    meta: { generated: "2026-11-08", amd_per_usd: 360.55, count: 2, unlocated: [], sources: ["a", "b"], link_checks: { ok: 1 }, flag: true, none: null },
    projects: PROJECTS,
  }));
  writeFileSync(paths.connections, JSON.stringify({
    nodes: [{ id: "dev:alpha", type: "developer", label: "Alpha", sources: [{ title: "t", url: "https://r" }], bankruptcy: { status: "case", cases: [{ case_number: "1" }] } },
      { id: "co:1", type: "company" }],
    edges: [{ source: "dev:alpha", target: "co:1", kind: "entity" }],
  }));
  writeFileSync(paths.sources, JSON.stringify({ sources: [{ name: "alpha.am", kind: "developer", crawler: "extra", status: "ok" }, { name: "unused.am" }] }));
  history.save(paths.history, { fields: history.FIELDS, snapshots: [
    { date: "2026-10-01", origin: "backfill", commit: "abc", amd_per_usd: 390, renamed: { old: "alpha-1" },
      rows: [["alpha-1", 1000, 1100, "finished", "verified", "Apartments", "Yerevan", "Kentron", "Alpha", "A"]] }] });
  return { dir, paths };
}

test("b stores booleans as 1/0 and keeps null", () => {
  assert.deepEqual([true, false, null, undefined, 0, 2, ""].map(exportDb.b), [1, 0, null, null, 0, 1, 0]);
});

test("js serialises like json.dumps(ensure_ascii=False) and drops empty values", () => {
  assert.equal(exportDb.js(["a", "é"]), '["a", "é"]');
  assert.equal(exportDb.js({ a: [1, 2] }), '{"a": [1, 2]}');
  assert.deepEqual([null, undefined, [], {}].map(exportDb.js), [null, null, null, null]);
});

test("meta rows stringify values like Python str()", () => {
  const rows = exportDb.metaRows({ generated: "d", rate: 360.55, n: 3, off: false, none: null, list: [1], empty: [] }, [{}, {}]);
  assert.deepEqual(rows, [
    { key: "generated", value: "d" }, { key: "rate", value: "360.55" }, { key: "n", value: "3" },
    { key: "off", value: "False" }, { key: "none", value: "None" }, { key: "list", value: "[1]" },
    { key: "empty", value: null }, { key: "project_count", value: "2" },
  ]);
});

test("child rows cover every one-to-many part of a project", () => {
  const child = exportDb.childRows(PROJECTS[0]!);
  assert.equal(child.project_sources!.length, 2);
  assert.deepEqual(child.project_price_obs![0], { project_id: "alpha-1", source: "alpha.am", kind: "m2", usd: 1200, amd: undefined, usd_m2: 1200, raw: undefined, used: 1, flags: '["a", "é"]' });
  assert.equal(child.project_price_obs![1]!.flags, null);
  assert.deepEqual(child.project_prices_by_rooms!.map((r) => [r.current, r.rooms]), [[1, "2"], [0, "3"]]);
  assert.deepEqual(child.project_media!.map((r) => [r.kind, r.seq]), [["image", 0], ["image", 1], ["video", 0]]);
  assert.deepEqual(child.project_contacts!.map((r) => [r.kind, r.value]), [["phone", "+374"], ["facebook", "fb"]]);
  assert.equal(child.project_working_hours![0]!.days, '["Mo", "Tu"]');
  assert.deepEqual(child.project_notes!.map((r) => [r.kind, r.value]), [["price_flag", "flag"], ["merged_id", "old-1"]]);
});

test("developer rows are ordered by project count with their research in child tables", () => {
  const [rows, children] = exportDb.developerRows([PROJECTS[0]!, PROJECTS[1]!, { id: "c", developer_group: "Alpha" }]);
  assert.deepEqual(rows.map((r) => [r.name, r.projects, r.grade]), [["Alpha", 2, "B"], ["Unknown developer", 1, undefined]]);
  assert.equal(rows[0]!.court_by_individuals, 1);
  assert.deepEqual(children.developer_links!.map((l) => l.kind), ["verify", "news", "positive", "searched_name"]);
  assert.equal(children.developer_flags!.length, 1);
  assert.equal(children.developer_entities![0]!.name_en, "Alpha LLC");
  assert.equal(children.developer_cases![0]!.case_number, "C-1");
});

test("source rows list the registry first by project count, then developer sites seen in the data", () => {
  const { paths } = fixture();
  const rows = exportDb.sourceRows(PROJECTS, paths.sources);
  assert.deepEqual(rows.map((r) => [r.name, r.projects, r.in_registry]), [["alpha.am", 2, 1], ["dir.am", 1, 0], ["unused.am", 0, 1]]);
  assert.equal(rows[1]!.kind, "developer site");
});

test("build writes every table with Python-compatible storage classes", () => {
  const { dir, paths } = fixture();
  const db = exportDb.build(join(dir, "out", "x.sqlite"), paths);
  const one = (sql: string) => db.prepare(sql).get() as Record<string, unknown>;
  assert.deepEqual(exportDb.counts(db).filter(([, n]) => n).map(([t]) => t), [
    "connection_edges", "connection_nodes", "developer_cases", "developer_entities", "developer_flags", "developer_links",
    "developers", "meta", "project_contacts", "project_geo_obs", "project_history", "project_media", "project_notes",
    "project_price_obs", "project_prices_by_floor", "project_prices_by_rooms", "project_renames", "project_sources", "project_working_hours",
    "projects", "snapshots", "sources"]);
  assert.deepEqual({ ...one("SELECT typeof(usd_m2_min) a, typeof(usd_m2_max) b, typeof(min_area_m2) c, typeof(discount_pct) d, typeof(floors) e, typeof(stage_estimated) f, typeof(sold_out) g, typeof(progress_pct) h FROM projects WHERE id = 'alpha-1'") },
    { a: "integer", b: "real", c: "real", d: "real", e: "text", f: "integer", g: "integer", h: "null" });
  assert.deepEqual({ ...one("SELECT value FROM meta WHERE key = 'amd_per_usd'") }, { value: "360.55" });
  assert.deepEqual({ ...one("SELECT value FROM meta WHERE key = 'project_count'") }, { value: "2" });
  assert.deepEqual({ ...one("SELECT developer_grade g, location_verdict l, price_verdict p FROM projects WHERE id = 'alpha-1'") }, { g: "B", l: "correct", p: "confirmed" });
  assert.deepEqual({ ...one("SELECT old_id, new_id FROM project_renames") }, { old_id: "old", new_id: "alpha-1" });
  assert.deepEqual({ ...one("SELECT commit_sha, project_count, amd_per_usd FROM snapshots") }, { commit_sha: "abc", project_count: 1, amd_per_usd: 390 });
  assert.deepEqual({ ...one("SELECT url, bankruptcy FROM connection_nodes WHERE id = 'dev:alpha'") }, { url: "https://r", bankruptcy: "case" });
  assert.deepEqual({ ...one("SELECT COUNT(*) n FROM v_bankruptcies") }, { n: 1 });
  assert.deepEqual({ ...one("SELECT id FROM project_search WHERE project_search MATCH 'Kentron'") }, { id: "alpha-1" });
  assert.deepEqual({ ...one("SELECT avg_usd_m2 FROM v_district_prices") }, { avg_usd_m2: 1200 });
  db.close();
});

test("build replaces an existing database file", () => {
  const { dir, paths } = fixture();
  const out = join(dir, "x.sqlite");
  exportDb.build(out, paths).close();
  const db = exportDb.build(out, paths);
  assert.equal(exportDb.counts(db).find(([t]) => t === "projects")![1], 2);
  db.close();
});

test("update_docs rewrites only the counts block", () => {
  const doc = join(tmp(), "db.md");
  writeFileSync(doc, "intro\n<!-- counts -->\nold\n<!-- /counts -->\noutro\n");
  exportDb.updateDocs(doc, [["projects", 1234], ["meta", 5]], "2026-11-08");
  assert.equal(readFileSync(doc, "utf8"),
    "intro\n<!-- counts -->\n_Data generated 2026-11-08._\n\n| Table | Rows |\n| --- | ---: |\n| `projects` | 1,234 |\n| `meta` | 5 |\n<!-- /counts -->\noutro\n");
  writeFileSync(doc, "no markers");
  exportDb.updateDocs(doc, [["a", 1]], "d");
  assert.equal(readFileSync(doc, "utf8"), "no markers");
  exportDb.updateDocs(join(tmp(), "missing.md"), [], "d");
});
