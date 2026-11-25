/**
 * Armenia new-builds data pipeline CLI (used by the /nb-* project skills).
 *
 * Usage:
 *     node scraper/pipeline.ts status
 *     node scraper/pipeline.ts crawl [--fresh] [--only karucapatoxic,extra,catalogs,enrich] [--extra-sources geoln,dignisi]
 *     node scraper/pipeline.ts build            # rebuild web/data/projects.json + change report
 *     node scraper/pipeline.ts audit [prices|locations|stages|reputation|all] [--batches N]
 *     node scraper/pipeline.ts diff             # compare current projects.json with the last snapshot
 *
 * Outputs:
 *     scraper/reports/diff-<timestamp>.md|json      what changed since the previous build
 *     scraper/reports/queue-<kind>-<i>.json          work queues for verification agents
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { clock, counter, pyCompare, pyDumps, pyRound, title, today } from "./pycompat.ts";

/** A project record: the dataset is loose JSON, so fields are read defensively. */
export type Project = Record<string, any>;

export const HERE = import.meta.dirname;
export const ROOT = dirname(HERE);
export const DATA = join(ROOT, "web", "data", "projects.json");
export const SNAPSHOT = join(HERE, "reports", "projects.prev.json");
export const REPORTS = join(HERE, "reports");
export const SOURCES = join(HERE, "sources.json");
export const CRAWLERS: Record<string, [string[], string[]]> = {
  karucapatoxic: [["karucapatoxic.ts"], [".cache"]],
  extra: [["extra_sources.ts"], [".cache_extra"]],
  catalogs: [["catalog_projects.ts"], [".cache_catalogs"]],
  enrich: [["enrich_websites.ts"], [".cache_web"]],
};
export const PRICE_JUMP = 0.1;
export const MOVE_M = 150;

const USAGE = `usage: pipeline.ts {crawl,build,diff,audit,status} ...
  crawl [--fresh] [--only ${Object.keys(CRAWLERS).join(",")}] [--extra-sources KEYS]
  build
  diff
  audit [prices|locations|stages|reputation|all] [--batches N]
  status`;

/** Python truthiness for JSON values. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/** `str(value)` for JSON values. */
export function pyStr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

/** `str(value)` for a number Python holds as a float. */
function pyFloatStr(v: number | null | undefined): string {
  if (v === null || v === undefined) return "None";
  return Number.isInteger(v) && Math.abs(v) < 1e16 ? `${v}.0` : String(v);
}

/** `datetime.now().strftime("%Y%m%d-%H%M")` */
function stamp(): string {
  const d = clock.now();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Python's `json.dumps(obj, ensure_ascii=False, indent=1)`. */
function dumps(obj: unknown): string {
  return pyDumps(obj, { ensureAscii: false, indent: 1 });
}

function fail(message: string): never {
  throw new Error(message);
}

/** Run `node <script> ...` in scraper/, failing the pipeline when the step fails. */
export function run(cmd: string[], env?: Record<string, string>): void {
  process.stderr.write(`$ ${cmd.join(" ")}\n`);
  const r = spawnSync(process.execPath, cmd, { cwd: HERE, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  if (r.status !== 0) fail(`Command '${cmd.join(" ")}' failed with ${r.signal ?? `exit status ${r.status}`}`);
}

export function loadProjects(path: string): Project[] {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { projects: Project[] }).projects : [];
}

export function haversineM(a: Project, b: Project): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const [la1, lo1, la2, lo2] = [rad(a.lat), rad(a.lng), rad(b.lat), rad(b.lng)] as [number, number, number, number];
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// ---------------------------------------------------------------- crawl
/** Re-run scrapers. --fresh moves caches aside (renamed, never deleted) so pages are fetched again. */
export function cmdCrawl(args: { fresh?: boolean; only?: string; extraSources?: string }): void {
  const only = (args.only || Object.keys(CRAWLERS).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const at = stamp();
  for (const name of only) {
    const crawler = CRAWLERS[name];
    if (!crawler) fail(`unknown crawler '${name}'; choose from ${Object.keys(CRAWLERS).join(", ")}`);
    const [scripts, caches] = crawler;
    if (args.fresh) {
      for (const c of caches) if (existsSync(join(HERE, c))) renameSync(join(HERE, c), join(HERE, `${c}.bak-${at}`));
    }
    const extra = name === "extra" && args.extraSources ? args.extraSources.split(",") : [];
    const env = name === "catalogs" ? { CATALOG_CACHE: join(HERE, ".cache_catalogs") } : undefined;
    for (const script of scripts) run([script, ...extra], env);
  }
  updateSourceRegistry(only);
}

export function updateSourceRegistry(crawled: string[]): void {
  if (!existsSync(SOURCES)) return;
  const reg = JSON.parse(readFileSync(SOURCES, "utf8")) as { sources?: Project[] };
  const day = today();
  for (const s of reg.sources ?? []) if (crawled.includes(s.crawler)) s.last_crawled = day;
  writeFileSync(SOURCES, dumps(reg), "utf8");
}

// ---------------------------------------------------------------- build + diff
export function cmdBuild(): void {
  mkdirSync(REPORTS, { recursive: true });
  if (existsSync(DATA)) copyFileSync(DATA, SNAPSHOT);
  if (existsSync(join(ROOT, ".env"))) run(["make_config.ts"]);
  run(["datalex.ts", "--save-index"]);
  run(["build_dataset.ts"]);
  run(["history.ts", "append", "--prev", SNAPSHOT]);
  run(["export_db.ts"]);
  cmdDiff();
}

/** Key projects by every source URL so renamed/merged records still match across builds. */
export function _index(projects: Project[]): Map<string, Project> {
  const idx = new Map<string, Project>();
  for (const p of projects) {
    for (const s of p.sources || []) if (s.url && !idx.has(s.url)) idx.set(s.url, p);
  }
  return idx;
}

export interface Diff {
  old_count: number;
  new_count: number;
  added: string[];
  removed: string[];
  price: { title: string; from: number | null; to: number | null; pct: number | null }[];
  stage: { title: string; from: string | null; to: string | null }[];
  moved: { title: string; metres: number }[];
  grade: { developer: string | null; from: string | null; to: string | null }[];
}

/** Changes between two builds: added/removed projects, price, stage, location and grade changes. */
export function diff(old: Project[], current: Project[]): Diff {
  const oldIdx = _index(old);
  const newIdx = _index(current);
  const matched = new Set<Project>();
  const added: string[] = [];
  const changes: Pick<Diff, "price" | "stage" | "moved" | "grade"> = { price: [], stage: [], moved: [], grade: [] };
  for (const p of current) {
    let prev: Project | undefined;
    for (const s of p.sources || []) {
      prev = oldIdx.get(s.url);
      if (prev) break;
    }
    if (!prev) {
      added.push(p.title);
      continue;
    }
    matched.add(prev);
    const a: number | null = prev.usd_m2_min ?? null;
    const b: number | null = p.usd_m2_min ?? null;
    if (a && b && Math.abs(b / a - 1) >= PRICE_JUMP) {
      changes.price.push({ title: p.title, from: a, to: b, pct: pyRound((b / a - 1) * 100, 1) });
    } else if (truthy(a) !== truthy(b)) {
      changes.price.push({ title: p.title, from: a, to: b, pct: null });
    }
    if ((prev.stage ?? null) !== (p.stage ?? null)) {
      changes.stage.push({ title: p.title, from: prev.stage ?? null, to: p.stage ?? null });
    }
    const d = haversineM(prev, p);
    if (d >= MOVE_M) changes.moved.push({ title: p.title, metres: pyRound(d) });
    const ga = (prev.developer_rep || {}).grade ?? null;
    const gb = (p.developer_rep || {}).grade ?? null;
    if (ga !== gb) changes.grade.push({ developer: p.developer_group ?? null, from: ga, to: gb });
  }
  const removed = old
    .filter((p) => !matched.has(p) && !(p.sources || []).some((s: Project) => newIdx.has(s.url)))
    .map((p) => p.title);
  const grades = new Map<string, Diff["grade"][number]>();
  for (const c of changes.grade) grades.set(JSON.stringify([c.developer, c.from, c.to]), c);
  changes.grade = [...grades.values()];
  return { old_count: old.length, new_count: current.length, added, removed, ...changes };
}

export function cmdDiff(): void {
  const old = loadProjects(SNAPSHOT);
  const current = loadProjects(DATA);
  if (!old.length) {
    process.stderr.write("no previous snapshot; nothing to diff\n");
    return;
  }
  const d = diff(old, current);
  const at = stamp();
  mkdirSync(REPORTS, { recursive: true });
  writeFileSync(join(REPORTS, `diff-${at}.json`), dumps(d), "utf8");
  const lines = [
    `# Build diff ${at}`,
    "",
    `Projects: ${d.old_count} → ${d.new_count}`,
    `Added: ${d.added.length} · Removed: ${d.removed.length} · Price changes: ${d.price.length} · ` +
      `Stage changes: ${d.stage.length} · Moved pins: ${d.moved.length} · Grade changes: ${d.grade.length}`,
    "",
  ];
  for (const key of ["added", "removed"] as const) {
    if (d[key].length) lines.push(`## ${title(key)}`, ...d[key].slice(0, 50).map((t) => `- ${t}`), "");
  }
  if (d.price.length) {
    lines.push(`## ${title("price")}`, ...d.price.slice(0, 80).map((c) => `- ${c.title}: ${pyStr(c.from)} → ${pyStr(c.to)} (${c.pct === null ? "None" : pyFloatStr(c.pct)}%)`), "");
  }
  if (d.stage.length) {
    lines.push(`## ${title("stage")}`, ...d.stage.slice(0, 80).map((c) => `- ${c.title}: ${pyStr(c.from)} → ${pyStr(c.to)}`), "");
  }
  if (d.moved.length) lines.push(`## ${title("moved")}`, ...d.moved.slice(0, 80).map((c) => `- ${c.title}: ${c.metres} m`), "");
  if (d.grade.length) {
    lines.push(`## ${title("grade")}`, ...d.grade.slice(0, 80).map((c) => `- ${pyStr(c.developer)}: ${pyStr(c.from)} → ${pyStr(c.to)}`), "");
  }
  writeFileSync(join(REPORTS, `diff-${at}.md`), lines.join("\n"), "utf8");
  console.log(lines.slice(0, 4).join("\n"));
  console.log(`report: scraper/reports/diff-${at}.md`);
}

// ---------------------------------------------------------------- audit queues
export function _batches<T>(items: T[], n: number): T[][] {
  if (!items.length) return [];
  return Array.from({ length: n }, (_, i) => items.filter((_, j) => j % n === i));
}

const sourceUrls = (p: Project): string[] => (p.sources as Project[]).filter((s) => s.url).map((s) => s.url);

export function auditPrices(projects: Project[]): Project[] {
  const out: Project[] = [];
  for (const p of projects) {
    const reasons: string[] = [];
    const flags: string[] = p.price_flags || [];
    if (flags.some((f) => f.includes("disagree") || f.includes("ignored"))) reasons.push("source conflict");
    if (p.price_confidence === "low" || p.price_confidence === "rejected") reasons.push("low confidence");
    if (p.discount_pct !== null && p.discount_pct !== undefined && Math.abs(p.discount_pct) >= 35) {
      reasons.push(`${pyFloatStr(p.discount_pct)}% vs local median`);
    }
    if (reasons.length && !truthy(p.price_verification)) {
      out.push({
        id: p.id, title: p.title, developer: p.developer_group, district: p.district ?? null,
        current_usd_m2: p.usd_m2_min ?? null, current_amd_m2: p.amd_m2_min ?? null, usd_from: p.usd_from ?? null,
        reasons,
        observations: ((p.price_obs || []) as Project[]).map((o) =>
          Object.fromEntries(["source", "kind", "usd", "amd", "raw", "usd_m2"].map((k) => [k, o[k] ?? null]))),
        source_urls: sourceUrls(p),
      });
    }
  }
  return out;
}

export function auditLocations(projects: Project[]): Project[] {
  const file = join(HERE, "location_audit.json");
  const audit = new Map<string, Project>();
  if (existsSync(file)) for (const r of JSON.parse(readFileSync(file, "utf8")) as Project[]) audit.set(r.id, r);
  const out: Project[] = [];
  for (const p of projects) {
    if (truthy(p.location_check)) continue; // already verified by hand
    const a = audit.get(p.id) ?? {};
    const why: string[] = [];
    if ((a.street_dist_m || 0) >= 400) why.push(`pin ${pyStr(a.street_dist_m)} m from ${pyStr(a.street_name)}`);
    if (p.geo_precision === "district" || p.geo_precision === "city") why.push(`approximate (${p.geo_precision})`);
    if ((p.geo_spread_m || 0) > 300) why.push(`sources disagree by ${pyStr(p.geo_spread_m)} m`);
    if ((p.location_note || "").startsWith("location uncertain")) why.push(p.location_note);
    if (why.length) {
      out.push({
        id: p.id, title: p.title, address: p.address ?? null, lat: p.lat, lng: p.lng,
        district: p.district ?? null, region: p.region ?? null, geo_precision: p.geo_precision ?? null,
        why, sources: sourceUrls(p),
      });
    }
  }
  return out;
}

export function auditStages(projects: Project[]): Project[] {
  const day = today();
  const out: Project[] = [];
  for (const p of projects) {
    const overdue = (p.stage === "in progress" || p.stage === "just started") && (p.completion || "9999") < day;
    if (truthy(p.stage_check) && !overdue) continue;
    if (p.stage === "unknown" || overdue) {
      out.push({
        id: p.id, title: p.title, developer: p.developer_group, address: p.address ?? null,
        district: p.district ?? null, region: p.region ?? null, lat: p.lat, lng: p.lng,
        status_raw: p.status ?? null, completion: p.completion ?? null, floors: p.floors ?? null,
        reason: overdue ? "past completion date but not finished" : "unknown stage",
        sources: sourceUrls(p),
      });
    }
  }
  return out;
}

export function auditReputation(projects: Project[]): Project[] {
  const groups = new Map<string, Project[]>();
  for (const p of projects) {
    const g = p.developer_group || "";
    if (g === "Unknown developer" || g.endsWith("(developer n/a)")) continue;
    const members = groups.get(g);
    if (members) members.push(p);
    else groups.set(g, [p]);
  }
  const out: Project[] = [];
  for (const [name, members] of groups) {
    const rep: Project = members[0]!.developer_rep || {};
    const research: Project = rep.research || {};
    const stale = rep.data !== "full" || research.confidence === "low";
    if (stale) {
      const withSite = members.find((m) => m.developer_website || m.website);
      const variants = new Set<string>();
      for (const m of members) if (m.developer) variants.add(m.developer);
      out.push({
        developer: name, name_variants: [...variants].sort(pyCompare), projects: members.length,
        stages: counter(members.map((m) => m.stage ?? null)),
        website: withSite ? withSite.developer_website || withSite.website : null,
        sample_projects: members.map((m) => m.title).slice(0, 6),
        reason: truthy(research) ? "low-confidence research" : "no research",
      });
    }
  }
  return out;
}

export const AUDITS: Record<string, (projects: Project[]) => Project[]> = {
  prices: auditPrices, locations: auditLocations, stages: auditStages, reputation: auditReputation,
};

export function cmdAudit(args: { kind: string; batches: number }): void {
  const projects = loadProjects(DATA);
  const kinds = args.kind === "all" ? Object.keys(AUDITS) : [args.kind];
  mkdirSync(REPORTS, { recursive: true });
  for (const kind of kinds) {
    for (const name of readdirSync(REPORTS)) {
      if (name.startsWith(`queue-${kind}-`) && name.endsWith(".json")) renameSync(join(REPORTS, name), join(REPORTS, `${name}.done`));
    }
    const items = AUDITS[kind]!(projects);
    _batches(items, Math.max(1, Math.min(args.batches, items.length || 1))).forEach((batch, i) => {
      writeFileSync(join(REPORTS, `queue-${kind}-${i + 1}.json`), dumps(batch), "utf8");
    });
    console.log(`${kind}: ${items.length} items → scraper/reports/queue-${kind}-*.json`);
  }
}

// ---------------------------------------------------------------- status
export function cmdStatus(): void {
  const projects = loadProjects(DATA);
  const meta: Project = existsSync(DATA) ? JSON.parse(readFileSync(DATA, "utf8")).meta : {};
  const reps = new Map<string, Project>();
  for (const p of projects) if (truthy(p.developer_rep)) reps.set(p.developer_group, p.developer_rep);
  const names = (re: RegExp) => (existsSync(REPORTS) ? readdirSync(REPORTS).filter((n) => re.test(n)).sort(pyCompare) : []);
  const registry: Project[] = existsSync(SOURCES) ? JSON.parse(readFileSync(SOURCES, "utf8")).sources ?? [] : [];
  const by = (key: string) => counter(projects.map((p) => p[key] ?? null));
  console.log(pyDumps({
    generated: meta.generated ?? null, projects: projects.length, sources: (meta.sources ?? []).length,
    stages: by("stage"), price_confidence: by("price_confidence"), geo_precision: by("geo_precision"),
    developer_grades: counter([...reps.values()].map((r) => r.grade + (r.data === "full" ? "" : "?"))),
    pending_queues: names(/^queue-.*\.json$/),
    last_diff: names(/^diff-.*\.md$/).slice(-1),
    sources_registry: registry.map((s) => Object.fromEntries(["name", "status", "last_crawled"].map((k) => [k, s[k] ?? null]))),
  }, { ensureAscii: false, indent: 1 }));
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case "crawl": {
        const { values } = parseArgs({
          args: rest, options: { fresh: { type: "boolean" }, only: { type: "string" }, "extra-sources": { type: "string" } },
        });
        cmdCrawl({ fresh: values.fresh, only: values.only, extraSources: values["extra-sources"] });
        return 0;
      }
      case "build":
        parseArgs({ args: rest, options: {} });
        cmdBuild();
        return 0;
      case "diff":
        parseArgs({ args: rest, options: {} });
        cmdDiff();
        return 0;
      case "audit": {
        const { values, positionals } = parseArgs({ args: rest, options: { batches: { type: "string", default: "3" } }, allowPositionals: true });
        const kind = positionals[0] ?? "all";
        const batches = Number(values.batches);
        if (positionals.length > 1 || !Number.isInteger(batches) || !(kind === "all" || kind in AUDITS)) throw new TypeError("bad audit arguments");
        cmdAudit({ kind, batches });
        return 0;
      }
      case "status":
        parseArgs({ args: rest, options: {} });
        cmdStatus();
        return 0;
      default:
        process.stderr.write(`${USAGE}\n`);
        return 2;
    }
  } catch (e) {
    if (e instanceof TypeError) {
      process.stderr.write(`${USAGE}\nerror: ${e.message}\n`);
      return 2;
    }
    process.stderr.write(`${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main();
