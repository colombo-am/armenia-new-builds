/**
 * Publish gate: decide what of a freshly built dataset may go live, against the last published one.
 *
 * Automated refreshes publish without a human review, so every new or changed figure must carry
 * verification evidence or it does not go out:
 *
 *   apply  per item, on web/data/projects.json
 *          - a new project is held back unless its location is checked (location_check verdict
 *            correct/moved) or the pin came straight from a source (geo_precision exact);
 *          - a new project's price is removed unless verified (price_verification confirmed/corrected);
 *          - on an existing project, an unverified jump of 30 % or more in any price figure, a new price
 *            where there was none, or any implausible price reverts the price fields to the published
 *            ones; a verification counts only if it differs from the published one (a stale
 *            "confirmed" carried over from an earlier check does not cover a new figure);
 *          - a stage that moves backwards (or to stalled/unknown) without a stage_check is reverted;
 *          - a pin that moves 1 km or more without a location check is reverted with its area.
 *          Held and reverted items are listed in scraper/reports/gate-<stamp>.json|md so the next
 *          refresh verifies them first.
 *   check  structural problems that block publishing outright: duplicate ids, missing fields,
 *          coordinates outside Armenia, meta.count mismatch, or a collapse in the project count.
 *
 * The gate imports only `node:` builtins and nothing from the checkout (no pycompat.ts, no fetch.ts), so the
 * workflow can run the copy from the base commit in isolation, extracted as gate.mts into an empty directory
 * and started with `env -u NODE_OPTIONS -u NODE_PATH node`, with GATE_ROOT pointing at the checkout.
 *
 * Usage:
 *   node scraper/publish_gate.ts apply --base-ref <commit>
 *   node scraper/publish_gate.ts check --base-ref <commit>
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type P = Record<string, any>;
interface Report {
  held: P[];
  reverted: P[];
  price_stripped: P[];
}

export const ROOT: string = process.env["GATE_ROOT"] || resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");
const DATA = join(ROOT, "web", "data", "projects.json");
const REPORTS = join(ROOT, "scraper", "reports");

const PRICE_JUMP = 0.3;
const JUMP_FIELDS = ["usd_m2_min", "usd_m2_max", "usd_from"] as const;
const PRICE_RANGE = [300, 15000] as const; // USD per m2; the whole dataset sits within 800-8,400
const MOVE_M = 1000;
const ARMENIA = { lat: [38.8, 41.4], lng: [43.3, 46.7] } as const; // same box build_dataset._valid_coords accepts
const MAX_DROP = [10, 0.05] as const; // fail when more than max(10, 5 %) of the published projects vanish
const PRICE_OK = new Set(["confirmed", "corrected"]);
const LOCATION_OK = new Set(["correct", "moved"]);
const STAGE_RANK = new Map([["not started", 0], ["just started", 1], ["in progress", 2], ["finished", 3]]);
const PRICE_FIELDS = ["usd_m2_min", "usd_m2_max", "amd_m2_min", "amd_m2_max", "usd_from", "amd_from", "prices_by_floor",
  "prices_by_rooms", "price_obs", "price_confidence", "price_flags", "price_verification", "price_updated",
  "discount_pct", "bench_usd_m2", "bench_n", "bench_scope"];
const STAGE_FIELDS = ["stage", "stage_estimated", "stage_check"];
const LOCATION_FIELDS = ["lat", "lng", "geo_precision", "geo_obs", "geo_spread_m", "geo_support", "geo_outliers",
  "location_check", "location_note", "region", "district", "elevation_m"];

// ---------------------------------------------------------------- Python semantics the gate relies on
/** `d.get(key)`: a missing key reads as None (null), never undefined. */
function get(d: P, key: string): any {
  return d[key] ?? null;
}

/** Python truthiness of a JSON value: None, False, 0, "", [] and {} are falsy. */
function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/** `x or {}` for a value that may be a dict. */
function dictOr(v: unknown): P {
  return truthy(v) ? (v as P) : {};
}

/** `x or []`. */
function listOr(v: unknown): any[] {
  return truthy(v) ? (v as any[]) : [];
}

/** `a == b` on parsed JSON. */
function pyEq(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(a ?? null, b ?? null);
}

/** Arithmetic on a JSON value: Python raises TypeError for a string or container, so the gate must not read NaN. */
function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return Number(v);
  throw new TypeError(`unsupported operand: ${JSON.stringify(v)}`);
}

/** `d["key"]`: a missing key raises KeyError. */
function req(d: P, key: string): any {
  if (!Object.hasOwn(d, key)) throw new Error(`KeyError: '${key}'`);
  return d[key];
}

/** Python float repr (integers print without ".0": JSON parsing erases the difference). */
function floatRepr(x: number): string {
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return String(x);
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(x));
  if (!m) return String(x);
  const sign = m[1] ?? "";
  let digits = (m[2] ?? "") + (m[3] ?? "");
  let exp = Number(m[4] ?? 0) + (m[2] ?? "").length - 1;
  const lead = digits.length - digits.replace(/^0+/, "").length;
  digits = digits.replace(/^0+/, "");
  exp -= lead;
  digits = digits.replace(/0+$/, "") || "0";
  if (exp < -4 || exp >= 16) {
    const mant = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${mant}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  if (exp < 0) return `${sign}0.${"0".repeat(-exp - 1)}${digits}`;
  if (digits.length <= exp + 1) return `${sign}${digits}${"0".repeat(exp + 1 - digits.length)}.0`;
  return `${sign}${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
}

/** `repr()` of a JSON value, as Python would print it. */
function pyRepr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return floatRepr(v);
  if (typeof v === "string") {
    const q = v.includes("'") && !v.includes('"') ? '"' : "'";
    const body = v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")
      .replaceAll(q, `\\${q}`);
    return q + body + q;
  }
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(", ")}]`;
  return `{${Object.entries(v as P).map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`).join(", ")}}`;
}

/** `str()` / f-string formatting of a JSON value. */
function pyStr(v: unknown): string {
  return typeof v === "string" ? v : pyRepr(v);
}

/** `json.dumps(value, ensure_ascii=False, indent=...)` for parsed JSON (default separators). */
function pyDumps(value: unknown, indent?: number): string {
  const [item, key] = indent === undefined ? [", ", ": "] : [",", ": "];
  const dump = (v: unknown, level: number): string => {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return Number.isNaN(v) ? "NaN" : v > 0 ? "Infinity" : "-Infinity";
      return floatRepr(v);
    }
    if (typeof v === "string") return JSON.stringify(v);
    const pad = indent === undefined ? "" : "\n" + " ".repeat(indent * (level + 1));
    const end = indent === undefined ? "" : "\n" + " ".repeat(indent * level);
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      return "[" + pad + v.map((x) => dump(x, level + 1)).join(item + pad) + end + "]";
    }
    const entries = Object.entries(v as object).filter(([, x]) => x !== undefined);
    if (!entries.length) return "{}";
    return "{" + pad + entries.map(([k, x]) => JSON.stringify(k) + key + dump(x, level + 1)).join(item + pad) + end + "}";
  };
  return dump(value, 0);
}

/** Code-point string order, as Python's `sorted()` compares strings. */
function pyCompare(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

// ---------------------------------------------------------------- predicates
/** Distance in metres between two dicts with lat/lng. */
export function haversineM(a: P, b: P): number {
  const rad = (d: number) => d * (Math.PI / 180); // math.radians multiplies by the precomputed factor
  const [la1, lo1, la2, lo2] = [a["lat"], a["lng"], b["lat"], b["lng"]].map((x) => rad(num(x))) as [number, number, number, number];
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** True when `new` carries a check in `field` that is not the one already published. */
export function fresh(old: P, nw: P, field: string): boolean {
  return truthy(get(nw, field)) && !pyEq(get(nw, field), get(old, field));
}

export function pricePlausible(p: P): boolean {
  const v = get(p, "usd_m2_min");
  return v === null || (PRICE_RANGE[0] <= num(v) && num(v) <= PRICE_RANGE[1]);
}

export function priceVerified(p: P): boolean {
  return PRICE_OK.has(dictOr(get(p, "price_verification"))["verdict"]) && pricePlausible(p);
}

export function locationChecked(p: P): boolean {
  return LOCATION_OK.has(dictOr(get(p, "location_check"))["verdict"]);
}

export function locationTrusted(p: P): boolean {
  return locationChecked(p) || get(p, "geo_precision") === "exact";
}

export function inArmenia(p: P): boolean {
  const lat = get(p, "lat");
  const lng = get(p, "lng");
  return typeof lat === "number" && typeof lng === "number"
    && ARMENIA.lat[0] <= lat && lat <= ARMENIA.lat[1] && ARMENIA.lng[0] <= lng && lng <= ARMENIA.lng[1];
}

export function priceJumped(old: P, nw: P): boolean {
  for (const f of JUMP_FIELDS) {
    const a = get(old, f);
    const b = get(nw, f);
    if (b !== null && (!truthy(a) || Math.abs(num(b) / num(a) - 1) >= PRICE_JUMP)) return true;
  }
  return false;
}

export function stageRegressed(old: P, nw: P): boolean {
  const a = get(old, "stage");
  const b = get(nw, "stage");
  if (pyEq(a, b) || !STAGE_RANK.has(a)) return false;
  return !STAGE_RANK.has(b) || STAGE_RANK.get(b)! < STAGE_RANK.get(a)!;
}

// ---------------------------------------------------------------- apply
function restore(nw: P, old: P, fields: readonly string[]): void {
  for (const f of fields) {
    if (Object.hasOwn(old, f)) nw[f] = structuredClone(old[f]);
    else delete nw[f];
  }
}

function stripPrice(p: P): void {
  for (const f of PRICE_FIELDS) {
    if (f === "price_verification" || f === "price_flags" || f === "price_obs") continue;
    const v = get(p, f);
    p[f] = Array.isArray(v) ? [] : v !== null && typeof v === "object" ? {} : null;
  }
  p["price_confidence"] = "none";
}

function match(base: P[]): (p: P) => P | null {
  const byId = new Map<unknown, P>();
  for (const p of base) byId.set(req(p, "id"), p);
  const byUrl = new Map<unknown, P>();
  for (const p of base) {
    for (const s of listOr(get(p, "sources"))) {
      if (truthy(get(s, "url")) && !byUrl.has(s["url"])) byUrl.set(s["url"], p);
    }
  }
  return (p) => {
    const id = req(p, "id");
    if (byId.has(id)) return byId.get(id)!;
    for (const s of listOr(get(p, "sources"))) {
      if (byUrl.has(get(s, "url"))) return byUrl.get(s["url"])!;
    }
    return null;
  };
}

/** True when a new project may be published (its price may be stripped). */
function reviewNew(p: P, report: Report): boolean {
  const reasons: string[] = [];
  if (!locationTrusted(p)) reasons.push(`location not verified (${pyStr(get(p, "geo_precision"))})`);
  if (!inArmenia(p)) reasons.push("coordinates outside Armenia");
  if (!truthy(get(p, "title")) || !truthy(get(p, "source_url"))) reasons.push("missing title or source");
  if (reasons.length) {
    report.held.push({ id: req(p, "id"), title: get(p, "title"), reasons });
    return false;
  }
  if (get(p, "usd_m2_min") !== null && !priceVerified(p)) {
    report.price_stripped.push({ id: req(p, "id"), title: get(p, "title"), usd_m2_min: p["usd_m2_min"] });
    stripPrice(p);
  }
  return true;
}

function reviewExisting(p: P, old: P, report: Report): void {
  const revert = (field: string, fields: readonly string[], frm: unknown, to: unknown): void => {
    report.reverted.push({ id: req(p, "id"), title: get(p, "title"), field, from: frm, to });
    restore(p, old, fields);
  };

  if (!pricePlausible(p) || (priceJumped(old, p) && !(priceVerified(p) && fresh(old, p, "price_verification")))) {
    revert("price", PRICE_FIELDS, get(old, "usd_m2_min"), get(p, "usd_m2_min"));
  }
  if (stageRegressed(old, p) && !fresh(old, p, "stage_check")) {
    revert("stage", STAGE_FIELDS, get(old, "stage"), get(p, "stage"));
  }
  const moved = inArmenia(old) && inArmenia(p) && haversineM(old, p) >= MOVE_M;
  if (moved && !(locationChecked(p) && fresh(old, p, "location_check"))) {
    revert("location", LOCATION_FIELDS, [old["lat"], old["lng"]], [p["lat"], p["lng"]]);
  }
}

/** Return [dataset safe to publish, report of held/reverted/price-stripped items]. Inputs are not modified. */
export function apply(base: P, nw: P): [P, Report] {
  nw = structuredClone(nw);
  const find = match(listOr(get(base, "projects")));
  const report: Report = { held: [], reverted: [], price_stripped: [] };
  const kept: P[] = [];
  for (const p of listOr(get(nw, "projects"))) {
    const old = find(p);
    if (old === null) {
      if (reviewNew(p, report)) kept.push(p);
      continue;
    }
    reviewExisting(p, old, report);
    kept.push(p);
  }
  nw["projects"] = kept;
  if (!Object.hasOwn(nw, "meta")) nw["meta"] = {};
  nw["meta"]["count"] = kept.length;
  return [nw, report];
}

// ---------------------------------------------------------------- check
/** Structural problems that must block publishing; empty when the dataset is sound. */
export function check(base: P, published: P): string[] {
  const errors: string[] = [];
  const projects: P[] = listOr(get(published, "projects"));
  const ids = projects.map((p) => get(p, "id"));
  const counts = new Map<unknown, number>();
  for (const i of ids) counts.set(i, (counts.get(i) ?? 0) + 1);
  const dupes = [...counts].filter(([, n]) => n > 1).map(([i]) => pyStr(i)).sort(pyCompare);
  if (dupes.length) errors.push(`duplicate ids: ${dupes.slice(0, 10).join(", ")}`);
  const count = get(dictOr(get(published, "meta")), "count");
  if (count !== projects.length) errors.push(`meta.count ${pyStr(count)} != ${projects.length} projects`);
  for (const p of projects) {
    for (const f of ["id", "title", "source_url"]) {
      if (!truthy(get(p, f))) errors.push(`${pyStr(get(p, "id"))}: missing ${f}`);
    }
    if (!inArmenia(p)) {
      errors.push(`${pyStr(get(p, "id"))}: coordinates outside Armenia (${pyStr(get(p, "lat"))}, ${pyStr(get(p, "lng"))})`);
    }
  }
  const oldN = listOr(get(base, "projects")).length;
  const allowed = Math.max(MAX_DROP[0], Math.trunc(oldN * MAX_DROP[1]));
  if (oldN - projects.length > allowed) {
    errors.push(`project count dropped from ${oldN} to ${projects.length} (more than ${allowed})`);
  }
  return errors;
}

// ---------------------------------------------------------------- CLI
export function loadBase(ref: string): P {
  const out = spawnSync("git", ["show", `${ref}:web/data/projects.json`], { cwd: ROOT, maxBuffer: 1 << 30 });
  if (out.error) throw out.error;
  if (out.status !== 0) throw new Error(`git show ${ref} failed (${out.status}): ${out.stderr.toString("utf8")}`);
  return JSON.parse(out.stdout.toString("utf8"));
}

const REPORT_SECTIONS: [keyof Report, string, (x: P) => string][] = [
  ["held", "Held back (new, unverified)", (x) => `: ${x["reasons"].join("; ")}`],
  ["reverted", "Reverted to the published value", (x) => ` ${x["field"]}: kept ${pyStr(x["from"])}, rejected ${pyStr(x["to"])}`],
  ["price_stripped", "Published without price (price unverified)", (x) => `: ${pyStr(x["usd_m2_min"])} $/m²`],
];

export function summary(report: Report): string {
  return `Held back: ${report.held.length} · Reverted: ${report.reverted.length} · `
    + `Published without price: ${report.price_stripped.length}`;
}

function stampNow(): string {
  const d = new Date();
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
}

export function writeReport(report: Report): string {
  try {
    mkdirSync(REPORTS);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const stamp = stampNow();
  writeFileSync(join(REPORTS, `gate-${stamp}.json`), pyDumps(report, 1), "utf8");
  const lines = [`# Publish gate ${stamp}`, "", summary(report), ""];
  for (const [key, heading, detail] of REPORT_SECTIONS) {
    if (report[key].length) {
      lines.push(`## ${heading}`, ...report[key].map((x) => `- ${pyStr(x["title"])} (${pyStr(x["id"])})${detail(x)}`), "");
    }
  }
  const path = join(REPORTS, `gate-${stamp}.md`);
  writeFileSync(path, lines.join("\n"), "utf8");
  return path;
}

function cmdApply(baseRef: string): number {
  const [published, report] = apply(loadBase(baseRef), JSON.parse(readFileSync(DATA, "utf8")));
  const tmp = DATA + ".tmp";
  writeFileSync(tmp, pyDumps(published), "utf8");
  renameSync(tmp, DATA);
  const path = writeReport(report);
  console.log(summary(report));
  console.log(`report: ${relative(ROOT, path)}`);
  return 0;
}

function cmdCheck(baseRef: string): number {
  const errors = check(loadBase(baseRef), JSON.parse(readFileSync(DATA, "utf8")));
  for (const e of errors.slice(0, 50)) console.log(`::error::${e}`);
  console.log("gate check: " + (errors.length ? "FAILED" : "ok"));
  return errors.length ? 1 : 0;
}

const USAGE = "usage: publish_gate.ts {apply,check} --base-ref BASE_REF";

export function main(argv: string[] = process.argv.slice(2)): number {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { "base-ref": { type: "string" } } });
  } catch (e) {
    console.error(`${USAGE}\npublish_gate.ts: error: ${(e as Error).message}`);
    return 2;
  }
  const [cmd, ...rest] = parsed.positionals;
  const baseRef = parsed.values["base-ref"];
  if ((cmd !== "apply" && cmd !== "check") || rest.length || baseRef === undefined) {
    console.error(`${USAGE}\npublish_gate.ts: error: expected a command (apply, check) and --base-ref`);
    return 2;
  }
  return cmd === "apply" ? cmdApply(baseRef) : cmdCheck(baseRef);
}

if (import.meta.main) process.exitCode = main();
