/**
 * Dataset history: one compact snapshot of every project per dataset date.
 *
 * export_db.ts rebuilds the SQLite file from scratch on every build, so this committed file
 * (web/data/history.json) is the durable record of how prices, stages and ratings changed. The
 * analytics page reads it for its trend charts, and export_db.ts flattens it into the
 * `snapshots`, `project_history` and `project_renames` tables.
 *
 * Snapshots are keyed by meta.generated: rebuilding on the same day replaces that day's snapshot
 * instead of adding a duplicate. `renamed` maps project ids that disappeared since the previous
 * snapshot to the id that took over their source URLs (merged duplicates), so a project's series
 * can be followed across merges.
 *
 * Usage:
 *   node scraper/history.ts append [--prev scraper/reports/projects.prev.json] [--origin build]
 *   node scraper/history.ts backfill   # rebuild from the git history of web/data/projects.json
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { writeText } from "./fetch.ts";
import { _index, loadProjects } from "./pipeline.ts";
import type { Project } from "./pipeline.ts";
import { pyCompare, pyDumps } from "./pycompat.ts";

export const ROOT = dirname(import.meta.dirname);
export const DATA = join(ROOT, "web", "data", "projects.json");
export const HISTORY = join(ROOT, "web", "data", "history.json");
export const FIELDS = ["id", "usd_m2_min", "usd_m2_max", "stage", "price_confidence", "kind", "region", "district",
  "developer", "grade"];
export const ORIGINS = ["backfill", "build", "refresh"];

export type Row = (string | number | null)[];
export interface Snapshot {
  date: string | null;
  origin?: string;
  commit?: string | null;
  amd_per_usd?: number | null;
  renamed: Record<string, string>;
  rows: Row[];
}
export interface History {
  fields: string[];
  snapshots: Snapshot[];
}

/** One project as a list aligned with FIELDS. */
export function projectRow(p: Project): Row {
  return [p.id ?? null, p.usd_m2_min ?? null, p.usd_m2_max ?? null, p.stage ?? null, p.price_confidence ?? null,
    p.kind ?? null, p.region ?? null, p.district ?? null, p.developer_group ?? null,
    (p.developer_rep || {}).grade ?? null];
}

/**
 * Compact snapshot of a projects.json document; rows are sorted by id for stable diffs.
 * `prev` is the previous build's projects, used to record merged ids in `renamed`.
 */
export function snapshot(data: Project, origin: string, options: { commit?: string | null; prev?: Project[] } = {}): Snapshot {
  const { commit = null, prev = [] } = options;
  const meta = data.meta || {};
  const projects: Project[] = data.projects || [];
  return {
    date: meta.generated ?? null, origin, commit, amd_per_usd: meta.amd_per_usd ?? null,
    renamed: renames(prev, projects),
    rows: projects.map(projectRow).sort((a, b) => pyCompare((a[0] as string) || "", (b[0] as string) || "")),
  };
}

/** Ids present in `old` but not in `new`, mapped to the new project that now holds one of their source URLs. */
export function renames(old: Project[], current: Project[]): Record<string, string> {
  const newIds = new Set(current.map((p) => p.id));
  const byUrl = _index(current);
  const out: Record<string, string> = {};
  for (const p of old) {
    if (newIds.has(p.id)) continue;
    for (const s of p.sources || []) {
      const target = byUrl.get(s.url);
      if (target) {
        out[p.id] = target.id;
        break;
      }
    }
  }
  return out;
}

/** Rename map equivalent to applying `first` and then `then`; identity mappings are dropped. */
export function compose(first: Record<string, string>, then: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(first)) out[k] = then[v] ?? v;
  Object.assign(out, then);
  return Object.fromEntries(Object.entries(out).filter(([k, v]) => k !== v));
}

/** Add `snap`, replacing a snapshot of the same date (its renames are kept and chained). */
export function upsert(hist: History, snap: Snapshot): History {
  if (!snap.date) throw new Error("snapshot has no date (meta.generated missing)");
  const same = hist.snapshots.find((s) => s.date === snap.date);
  const snaps = hist.snapshots.filter((s) => s !== same);
  if (same) snap = { ...snap, renamed: compose(same.renamed || {}, snap.renamed || {}) };
  snaps.push(snap);
  snaps.sort((a, b) => pyCompare(a.date!, b.date!));
  return { fields: FIELDS, snapshots: snaps };
}

export function load(path: string = HISTORY): History {
  if (!existsSync(path)) return { fields: FIELDS, snapshots: [] };
  const hist = JSON.parse(readFileSync(path, "utf8")) as History;
  if (JSON.stringify(hist.fields) !== JSON.stringify(FIELDS)) {
    throw new Error(`${path} has fields ${pyDumps(hist.fields ?? null)}, expected ${pyDumps(FIELDS)}; migrate it before appending`);
  }
  return hist;
}

/** Write one snapshot per line, so each refresh is a one-line git diff. */
export function save(path: string, hist: History): void {
  const lines = hist.snapshots.map((s) => pyDumps(s, { ensureAscii: false, separators: [",", ":"] }));
  writeText(path, '{"fields":' + pyDumps(hist.fields) + ',"snapshots":[\n' + lines.join(",\n") + "\n]}\n");
}

/** Flatten history into rows for the snapshots, project_history and project_renames tables. */
export function tableRows(hist: History): [Project[], Project[], Project[]] {
  const snaps: Project[] = [];
  const rows: Project[] = [];
  const renamed: Project[] = [];
  const names = ["project_id", ...FIELDS.slice(1)];
  for (const s of hist.snapshots) {
    snaps.push({ date: s.date, origin: s.origin ?? null, commit_sha: s.commit ?? null, project_count: s.rows.length,
      amd_per_usd: s.amd_per_usd ?? null });
    for (const r of s.rows) {
      rows.push({ date: s.date, ...Object.fromEntries(r.slice(0, names.length).map((v, i) => [names[i], v])) });
    }
    for (const k of Object.keys(s.renamed || {}).sort(pyCompare)) renamed.push({ date: s.date, old_id: k, new_id: s.renamed[k] });
  }
  return [snaps, rows, renamed];
}

// ---------------------------------------------------------------- commands
export function git(...args: string[]): string {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 30 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

export function headCommit(): string | null {
  try {
    return git("rev-parse", "--short", "HEAD").trim();
  } catch {
    return null;
  }
}

export function cmdAppend(args: { prev?: string; origin: string }): void {
  const data = JSON.parse(readFileSync(DATA, "utf8"));
  const snap = snapshot(data, args.origin, { commit: headCommit(), prev: args.prev ? loadProjects(args.prev) : [] });
  const hist = upsert(load(HISTORY), snap);
  save(HISTORY, hist);
  console.log(`history: ${snap.date} (${args.origin}) · ${snap.rows.length} projects · ` +
    `${Object.keys(snap.renamed).length} renamed · ${hist.snapshots.length} snapshots`);
}

/** Rebuild history from every committed projects.json, keeping the last commit of each dataset date. */
export function cmdBackfill(): void {
  const revs = git("log", "--reverse", "--format=%h", "--", "web/data/projects.json").split(/\s+/).filter(Boolean);
  let hist: History = { fields: FIELDS, snapshots: [] };
  let prev: Project[] = [];
  for (const rev of revs) {
    const data = JSON.parse(git("show", `${rev}:web/data/projects.json`));
    hist = upsert(hist, snapshot(data, "backfill", { commit: rev, prev }));
    prev = data.projects;
  }
  const known = new Set(hist.snapshots.map((s) => s.date));
  for (const s of load(HISTORY).snapshots) if (!known.has(s.date)) hist = upsert(hist, s);
  save(HISTORY, hist);
  console.log(`history: ${hist.snapshots.length} snapshots from ${revs.length} commits`);
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const [cmd, ...rest] = argv;
  const usage = "usage: history.ts {append [--prev FILE] [--origin backfill|build|refresh],backfill}";
  try {
    if (cmd === "append") {
      const { values } = parseArgs({ args: rest, options: { prev: { type: "string" }, origin: { type: "string" } } });
      const origin = values.origin ?? (process.env.HISTORY_ORIGIN || "build");
      if (!ORIGINS.includes(origin)) throw new TypeError(`argument --origin: invalid choice: '${origin}'`);
      cmdAppend({ prev: values.prev, origin });
      return 0;
    }
    if (cmd === "backfill") {
      parseArgs({ args: rest, options: {} });
      cmdBackfill();
      return 0;
    }
    process.stderr.write(`${usage}\n`);
    return 2;
  } catch (e) {
    if (e instanceof TypeError) {
      process.stderr.write(`${usage}\nerror: ${e.message}\n`);
      return 2;
    }
    process.stderr.write(`${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main();
