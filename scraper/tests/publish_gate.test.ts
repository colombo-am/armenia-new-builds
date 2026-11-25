import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as gate from "../publish_gate.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const GATE = join(ROOT, "scraper", "publish_gate.ts");

type P = Record<string, any>;

function proj(pid: string, kw: P = {}): P {
  return {
    id: pid, title: pid.toUpperCase(), source_url: `https://src/${pid}`, sources: [{ url: `https://src/${pid}` }],
    lat: 40.18, lng: 44.51, geo_precision: "exact", kind: "Apartments", stage: "in progress",
    usd_m2_min: null, price_confidence: "none", ...kw,
  };
}

const VERIFIED = { verdict: "confirmed", evidence_url: "https://x" };

function doc(...projects: P[]): P {
  return { meta: { generated: "2026-12-01", count: projects.length }, projects };
}

function run(base: P[], nw: P[]): [P, P] {
  return gate.apply(doc(...base), doc(...nw)) as [P, P];
}

function byId(result: [P, P]): Record<string, P> {
  return Object.fromEntries(result[0]["projects"].map((p: P) => [p["id"], p]));
}

// ---------------------------------------------------------------- new projects
test("new project with exact pin and no price is published", () => {
  const [published, report] = run([], [proj("a")]);
  assert.deepEqual(published["projects"].map((p: P) => p["id"]), ["a"]);
  assert.deepEqual(report["held"], []);
});

test("new project with unverified approximate location is held", () => {
  const [published, report] = run([], [proj("a", { geo_precision: "district" })]);
  assert.deepEqual(published["projects"], []);
  assert.equal(report["held"][0]["id"], "a");
});

test("new project with checked location is published", () => {
  const [published] = run([], [proj("a", { geo_precision: "street", location_check: { verdict: "correct" } })]);
  assert.equal(published["projects"].length, 1);
});

test("new project with unverified price is published without price", () => {
  const p = proj("a", { usd_m2_min: 1500, usd_m2_max: 1800, amd_m2_min: 540000, usd_from: 60000, price_confidence: "medium" });
  const out = byId(run([], [p]))["a"]!;
  assert.ok(out["usd_m2_min"] === null && out["usd_m2_max"] === null && out["usd_from"] === null);
  assert.equal(out["price_confidence"], "none");
});

test("new project with verified price keeps it", () => {
  const p = proj("a", { usd_m2_min: 1500, price_confidence: "verified", price_verification: VERIFIED });
  assert.equal(byId(run([], [p]))["a"]!["usd_m2_min"], 1500);
});

test("meta count follows published projects", () => {
  const [published] = run([], [proj("a"), proj("b", { geo_precision: "city" })]);
  assert.equal(published["meta"]["count"], 1);
});

// ---------------------------------------------------------------- prices of existing projects
test("unverified price jump is reverted", () => {
  const base = proj("a", { usd_m2_min: 1000, usd_m2_max: 1200, price_confidence: "verified", price_verification: VERIFIED });
  const nw = proj("a", { usd_m2_min: 2000, usd_m2_max: 2400, price_confidence: "medium" });
  const result = run([base], [nw]);
  const out = byId(result)["a"]!;
  assert.ok(out["usd_m2_min"] === 1000 && out["usd_m2_max"] === 1200 && out["price_confidence"] === "verified");
  assert.equal(result[1]["reverted"][0]["field"], "price");
});

test("verified price jump is kept", () => {
  const base = proj("a", { usd_m2_min: 1000 });
  const nw = proj("a", { usd_m2_min: 2000, price_confidence: "verified", price_verification: { verdict: "corrected" } });
  assert.equal(byId(run([base], [nw]))["a"]!["usd_m2_min"], 2000);
});

test("small price change is kept without verification", () => {
  const base = proj("a", { usd_m2_min: 1000 });
  const nw = proj("a", { usd_m2_min: 1100, price_confidence: "medium" });
  assert.equal(byId(run([base], [nw]))["a"]!["usd_m2_min"], 1100);
});

test("new price on a project that had none needs verification", () => {
  const base = proj("a");
  const nw = proj("a", { usd_m2_min: 1300, price_confidence: "medium" });
  assert.equal(byId(run([base], [nw]))["a"]!["usd_m2_min"], null);
});

test("price disappearing is allowed", () => {
  const base = proj("a", { usd_m2_min: 1000, price_confidence: "verified", price_verification: VERIFIED });
  const nw = proj("a", { usd_m2_min: null, price_confidence: "none" });
  assert.equal(byId(run([base], [nw]))["a"]!["usd_m2_min"], null);
});

test("stale verification does not cover a new price", () => {
  const base = proj("a", { usd_m2_min: 1000, price_confidence: "verified", price_verification: VERIFIED });
  const nw = proj("a", { usd_m2_min: 2000, price_confidence: "verified", price_verification: { ...VERIFIED } });
  assert.equal(byId(run([base], [nw]))["a"]!["usd_m2_min"], 1000);
});

test("unverified jump in starting price is reverted", () => {
  const base = proj("a", { usd_m2_min: 1000, usd_from: 50000 });
  const nw = proj("a", { usd_m2_min: 1000, usd_from: 120000 });
  assert.equal(byId(run([base], [nw]))["a"]!["usd_from"], 50000);
});

test("stale stage check does not cover a regression", () => {
  const check = { confidence: "high" };
  const base = proj("a", { stage: "finished", stage_check: check });
  const nw = proj("a", { stage: "in progress", stage_check: { ...check } });
  assert.equal(byId(run([base], [nw]))["a"]!["stage"], "finished");
});

test("stale location check does not cover a move", () => {
  const check = { verdict: "correct", evidence_url: "https://x" };
  const base = proj("a", { lat: 40.18, lng: 44.51, location_check: check });
  const nw = proj("a", { lat: 40.25, lng: 44.51, location_check: { ...check } });
  assert.equal(byId(run([base], [nw]))["a"]!["lat"], 40.18);
});

test("gate imports only node builtins", () => {
  const src = readFileSync(GATE, "utf8");
  const specs = [...src.matchAll(/^\s*import\b[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]!);
  assert.ok(specs.length > 0);
  assert.ok(specs.every((s) => s.startsWith("node:")), specs.join(", "));
  assert.doesNotMatch(src, /\bimport\s*\(|\brequire\s*\(|^\s*(import|export)\s+"|export\s+\*\s+from/m);
});

test("implausible price is reverted even if marked verified", () => {
  const base = proj("a", { usd_m2_min: 1000 });
  const nw = proj("a", { usd_m2_min: 99000, price_confidence: "verified", price_verification: VERIFIED });
  assert.equal(byId(run([base], [nw]))["a"]!["usd_m2_min"], 1000);
});

// ---------------------------------------------------------------- stage and location
test("unchecked stage regression is reverted", () => {
  const result = run([proj("a", { stage: "finished" })], [proj("a", { stage: "in progress" })]);
  assert.equal(byId(result)["a"]!["stage"], "finished");
  assert.equal(result[1]["reverted"][0]["field"], "stage");
});

test("checked stage regression is kept", () => {
  const base = proj("a", { stage: "finished" });
  const nw = proj("a", { stage: "stalled", stage_check: { confidence: "high" } });
  assert.equal(byId(run([base], [nw]))["a"]!["stage"], "stalled");
});

test("stage progress is kept", () => {
  assert.equal(byId(run([proj("a", { stage: "just started" })], [proj("a", { stage: "finished" })]))["a"]!["stage"], "finished");
});

test("unchecked long move is reverted with its area", () => {
  const base = proj("a", { lat: 40.18, lng: 44.51, district: "Kentron" });
  const nw = proj("a", { lat: 40.25, lng: 44.51, district: "Avan", geo_precision: "street" });
  const out = byId(run([base], [nw]))["a"]!;
  assert.deepEqual([out["lat"], out["lng"], out["district"]], [40.18, 44.51, "Kentron"]);
});

test("checked long move is kept", () => {
  const base = proj("a", { lat: 40.18, lng: 44.51 });
  const nw = proj("a", { lat: 40.25, lng: 44.51, location_check: { verdict: "moved" } });
  assert.equal(byId(run([base], [nw]))["a"]!["lat"], 40.25);
});

test("project matched by source url counts as existing", () => {
  const base = proj("old", { usd_m2_min: 1000, sources: [{ url: "https://shared" }] });
  const nw = proj("new", { usd_m2_min: 2500, price_confidence: "medium", geo_precision: "district", sources: [{ url: "https://shared" }] });
  const out = byId(run([base], [nw]));
  assert.ok("new" in out && out["new"]!["usd_m2_min"] === 1000);
});

// ---------------------------------------------------------------- structural check
test("check passes on a sound dataset", () => {
  assert.deepEqual(gate.check(doc(proj("a"), proj("b")), doc(proj("a"), proj("b"))), []);
});

test("check fails on a collapse in project count", () => {
  const many = (n: number) => doc(...Array.from({ length: n }, (_, i) => proj(`p${i}`)));
  assert.ok(gate.check(many(100), many(80)).some((e) => e.includes("dropped")));
  assert.deepEqual(gate.check(many(100), many(95)), []);
});

test("check fails on coordinates outside Armenia and missing fields", () => {
  const errors = gate.check(doc(), doc(proj("a", { lat: 55.7, lng: 37.6 }), proj("b", { title: "" })));
  assert.ok(errors.some((e) => e.includes("outside Armenia")));
  assert.ok(errors.some((e) => e.includes("missing title")));
});

test("check fails on duplicate ids and wrong count", () => {
  const bad = doc(proj("a"), proj("a"));
  bad["meta"]["count"] = 5;
  const errors = gate.check(doc(), bad);
  assert.ok(errors.some((e) => e.includes("duplicate")));
  assert.ok(errors.some((e) => e.includes("meta.count")));
});

test("current dataset passes unchanged", () => {
  const data = JSON.parse(readFileSync(join(ROOT, "web", "data", "projects.json"), "utf8"));
  const [published, report] = gate.apply(structuredClone(data), structuredClone(data));
  assert.ok(report.held.length === 0 && report.reverted.length === 0 && report.price_stripped.length === 0);
  assert.deepEqual(gate.check(data, published), []);
});

// ---------------------------------------------------------------- Python semantics worth pinning
test("a null or missing price field reads as None, not as a number", () => {
  assert.equal(gate.pricePlausible({}), true);
  assert.equal(gate.priceJumped({ usd_from: 0 }, { usd_from: 5 }), true);
  assert.equal(gate.priceJumped({ usd_from: 5 }, {}), false);
  assert.throws(() => gate.priceJumped({ usd_from: 5 }, { usd_from: "6" }));
});

test("an empty verification dict is not fresh; a changed one is", () => {
  assert.equal(gate.fresh({}, { price_verification: {} }, "price_verification"), false);
  assert.equal(gate.fresh({ price_verification: { a: 1, b: 2 } }, { price_verification: { b: 2, a: 1 } }, "price_verification"), false);
  assert.equal(gate.fresh({}, { price_verification: { a: 1 } }, "price_verification"), true);
});

test("a regression from an unknown stage is not a regression", () => {
  assert.equal(gate.stageRegressed({ stage: "stalled" }, { stage: "not started" }), false);
  assert.equal(gate.stageRegressed({ stage: "finished" }, { stage: "unknown" }), true);
  assert.equal(gate.stageRegressed({ stage: "finished" }, {}), true);
});

test("an id missing from a project raises, like a KeyError", () => {
  assert.throws(() => gate.apply(doc(), doc({ title: "x" })));
});

test("a stripped price keeps list and dict fields empty of the same type", () => {
  const p = proj("a", { usd_m2_min: 1500, prices_by_floor: [1, 2], prices_by_rooms: { "1": 3 }, price_flags: ["x"] });
  const out = byId(run([], [p]))["a"]!;
  assert.deepEqual([out["prices_by_floor"], out["prices_by_rooms"], out["price_flags"]], [[], {}, ["x"]]);
  assert.equal(out["bench_n"], null);
});

// ---------------------------------------------------------------- CLI
function sh(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
}

function fixtureRepo(base: P, working: P): string {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  mkdirSync(join(dir, "web", "data"), { recursive: true });
  mkdirSync(join(dir, "scraper"));
  const data = join(dir, "web", "data", "projects.json");
  const git = (...a: string[]) => {
    const r = sh("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], dir);
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q");
  writeFileSync(data, JSON.stringify(base));
  git("add", ".");
  git("commit", "-q", "-m", "base");
  writeFileSync(data, JSON.stringify(working));
  return dir;
}

function gateEnv(dir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GATE_ROOT: dir };
  delete env["NODE_OPTIONS"];
  delete env["NODE_PATH"];
  return env;
}

test("CLI apply publishes the safe dataset and writes the report", () => {
  const base = doc(proj("a", { usd_m2_min: 1000, price_confidence: "verified", price_verification: VERIFIED }));
  const working = doc(proj("a", { usd_m2_min: 2000, price_confidence: "medium" }), proj("b", { geo_precision: "city" }), proj("c"));
  const dir = fixtureRepo(base, working);
  const r = sh("node", [GATE, "apply", "--base-ref", "HEAD"], tmpdir(), gateEnv(dir));
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines[0], "Held back: 1 · Reverted: 1 · Published without price: 0");
  assert.match(lines[1]!, /^report: scraper\/reports\/gate-\d{8}-\d{4}\.md$/);
  const raw = readFileSync(join(dir, "web", "data", "projects.json"), "utf8");
  assert.ok(raw.startsWith('{"meta": {"generated": "2026-12-01", "count": 2}, "projects": [{"id": "a"'));
  const out = JSON.parse(raw);
  assert.deepEqual(out.projects.map((p: P) => [p.id, p.usd_m2_min]), [["a", 1000], ["c", null]]);
  const files = readdirSync(join(dir, "scraper", "reports")).sort();
  assert.equal(files.length, 2);
  const report = JSON.parse(readFileSync(join(dir, "scraper", "reports", files.find((f) => f.endsWith(".json"))!), "utf8"));
  assert.equal(report.held[0].id, "b");
  assert.equal(report.reverted[0].field, "price");
  const md = readFileSync(join(dir, "scraper", "reports", files.find((f) => f.endsWith(".md"))!), "utf8");
  assert.match(md, /^## Held back \(new, unverified\)\n- B \(b\): location not verified \(city\)\n/m);
  assert.match(md, /- A \(a\) price: kept 1000, rejected 2000\n/);
  assert.equal(readdirSync(join(dir, "web", "data")).join(), "projects.json");
});

test("CLI check passes on a sound dataset and fails with ::error:: lines", () => {
  const base = doc(proj("a"), proj("b"));
  const dir = fixtureRepo(base, doc(proj("a"), proj("b")));
  const ok = sh("node", [GATE, "check", "--base-ref", "HEAD"], tmpdir(), gateEnv(dir));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "gate check: ok\n");

  writeFileSync(join(dir, "web", "data", "projects.json"), JSON.stringify(doc(proj("a", { lat: 55.7, lng: 37.6 }), proj("a"))));
  const bad = sh("node", [GATE, "check", "--base-ref", "HEAD"], tmpdir(), gateEnv(dir));
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "::error::duplicate ids: a\n::error::a: coordinates outside Armenia (55.7, 37.6)\ngate check: FAILED\n");
});

test("CLI rejects a missing base ref, a bad command and missing arguments", () => {
  const dir = fixtureRepo(doc(proj("a")), doc(proj("a")));
  assert.notEqual(sh("node", [GATE, "check", "--base-ref", "no-such-ref"], tmpdir(), gateEnv(dir)).status, 0);
  assert.equal(sh("node", [GATE, "check"], tmpdir(), gateEnv(dir)).status, 2);
  assert.equal(sh("node", [GATE, "nope", "--base-ref", "HEAD"], tmpdir(), gateEnv(dir)).status, 2);
  assert.equal(sh("node", [GATE], tmpdir(), gateEnv(dir)).status, 2);
});

test("the gate runs extracted as gate.mts in an empty directory, as the workflow does", () => {
  const dir = fixtureRepo(doc(proj("a")), doc(proj("a"), proj("b", { geo_precision: "city" })));
  const iso = mkdtempSync(join(tmpdir(), "gate-iso-"));
  const mts = join(iso, "gate.mts");
  copyFileSync(GATE, mts);
  const env = { ...gateEnv(dir), NODE_OPTIONS: "--require /nonexistent/evil.cjs" };
  const r = sh("env", ["-u", "NODE_OPTIONS", "-u", "NODE_PATH", "node", mts, "apply", "--base-ref", "HEAD"], tmpdir(), env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Held back: 1 · Reverted: 0 · Published without price: 0\n/);
  const c = sh("env", ["-u", "NODE_OPTIONS", "-u", "NODE_PATH", "node", mts, "check", "--base-ref", "HEAD"], tmpdir(), env);
  assert.equal(c.status, 0, c.stderr);
  assert.equal(c.stdout, "gate check: ok\n");
});
