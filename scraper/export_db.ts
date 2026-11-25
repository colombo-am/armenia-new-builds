/**
 * Export the built dataset into one portable SQLite database.
 *
 * The web app reads web/data/projects.json; this script flattens the same data (plus the source
 * registry) into relational tables so it can be queried with SQL, and regenerates db/db.md's
 * row-count table.
 *
 * Usage: node scraper/export_db.ts [--out db/armenia-new-builds.sqlite]
 */
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import * as history from "./history.ts";
import { pyStr, truthy } from "./pipeline.ts";
import type { Project } from "./pipeline.ts";
import { pyCompare, pyDumps } from "./pycompat.ts";

export const ROOT = dirname(import.meta.dirname);
export const PROJECTS_JSON = join(ROOT, "web", "data", "projects.json");
export const CONNECTIONS_JSON = join(ROOT, "web", "data", "connections.json");
export const SOURCES_JSON = join(ROOT, "scraper", "sources.json");
export const DEFAULT_OUT = join(ROOT, "db", "armenia-new-builds.sqlite");

/** Input files of a build; tests point these at fixtures. */
export interface Paths {
  projects: string;
  connections: string;
  sources: string;
  history: string;
}
export const PATHS: Paths = { projects: PROJECTS_JSON, connections: CONNECTIONS_JSON, sources: SOURCES_JSON, history: history.HISTORY };

export const SCHEMA = `
PRAGMA journal_mode = DELETE;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE projects (
  id                  TEXT PRIMARY KEY,
  title               TEXT NOT NULL,
  title_full          TEXT,
  title_am            TEXT,
  title_ru            TEXT,
  kind                TEXT,            -- Apartments | Houses / townhouses | Mixed use | Commercial
  status              TEXT,            -- completed | under construction | planned | unknown
  stage               TEXT,            -- finished | in progress | just started | not started | stalled | unknown
  stage_estimated     INTEGER,         -- 1 = inferred, not stated by the source
  progress_pct        INTEGER,
  sold_out            INTEGER,
  region              TEXT,
  district            TEXT,
  address             TEXT,
  address_am          TEXT,
  sales_address       TEXT,
  source_region       TEXT,            -- region as written by the source, before normalization
  source_district     TEXT,
  lat                 REAL,
  lng                 REAL,
  elevation_m         INTEGER,
  geo_precision       TEXT,            -- exact | address | street | district
  geo_spread_m        INTEGER,         -- distance spread between source coordinates
  location_note       TEXT,
  location_verdict    TEXT,            -- correct | moved | unlocatable (manual re-check)
  location_evidence   TEXT,
  location_evidence_url TEXT,
  location_notes      TEXT,
  developer           TEXT,            -- name as written by the source
  developer_group     TEXT,            -- normalized developer, used for grouping and colors
  developer_inferred  INTEGER,         -- 1 = guessed from the project name/site, not stated
  developer_grade     TEXT,            -- A..E, copy of developers.grade
  developer_score     INTEGER,
  developer_website   TEXT,
  developer_about     TEXT,
  completion          TEXT,            -- normalized completion date/quarter as published
  completion_text     TEXT,            -- raw text from the source
  completion_year     INTEGER,
  start               TEXT,
  floors              TEXT,
  min_area_m2         REAL,
  usd_m2_min          INTEGER,         -- current asking price per m², USD
  usd_m2_max          INTEGER,
  amd_m2_min          INTEGER,
  amd_m2_max          INTEGER,
  usd_from            INTEGER,         -- cheapest listed unit, USD
  amd_from            INTEGER,
  last_known_usd_m2   INTEGER,         -- last price seen before it disappeared from the source
  last_known_amd_m2   INTEGER,
  currency_raw        TEXT,
  price_updated       TEXT,
  income_tax_refund   INTEGER,
  price_confidence    TEXT,            -- verified | high | medium | low | none
  price_verdict       TEXT,            -- confirmed | corrected | unverifiable (manual re-check)
  price_evidence_url  TEXT,
  price_evidence_text TEXT,
  price_notes         TEXT,
  bench_usd_m2        INTEGER,         -- median price of comparable projects
  bench_scope         TEXT,            -- district | region
  bench_n             INTEGER,
  discount_pct        REAL,            -- positive = cheaper than the benchmark, negative = pricier
  stage_confidence    TEXT,
  stage_evidence      TEXT,
  stage_evidence_url  TEXT,
  stage_imagery       TEXT,
  stage_notes         TEXT,
  info_score          INTEGER,         -- 0-100 completeness of the record
  description         TEXT,
  description_site    TEXT,
  email               TEXT,
  website             TEXT,
  contacts_via_developer INTEGER,
  popularity          INTEGER,
  source              TEXT,            -- source the record was first built from
  source_url          TEXT
);
CREATE INDEX ix_projects_region ON projects(region, district);
CREATE INDEX ix_projects_dev ON projects(developer_group);
CREATE INDEX ix_projects_stage ON projects(stage);
CREATE INDEX ix_projects_price ON projects(usd_m2_min);

CREATE TABLE project_sources (
  project_id TEXT NOT NULL REFERENCES projects(id),
  name       TEXT NOT NULL,
  url        TEXT,
  dead       TEXT,   -- 404 | dns | unreachable | parked when the page is gone (scraper/audit_links.py)
  content    TEXT,   -- changed:<reason> | unverified:<reason> when the page answers but was not confirmed
  checked    TEXT    -- date of those link checks
);
CREATE INDEX ix_project_sources ON project_sources(project_id);

CREATE TABLE project_price_obs (
  project_id TEXT NOT NULL REFERENCES projects(id),
  source     TEXT,
  kind       TEXT,      -- m2 | unit
  usd        REAL,
  amd        REAL,
  usd_m2     INTEGER,
  raw        TEXT,      -- price string as published
  used       INTEGER,   -- 1 = fed the reconciled price on projects
  flags      TEXT       -- JSON array of parsing/consensus warnings
);
CREATE INDEX ix_price_obs ON project_price_obs(project_id);

CREATE TABLE project_geo_obs (
  project_id TEXT NOT NULL REFERENCES projects(id),
  source     TEXT,
  lat        REAL,
  lng        REAL,
  address    TEXT
);
CREATE INDEX ix_geo_obs ON project_geo_obs(project_id);

CREATE TABLE project_prices_by_rooms (
  project_id TEXT NOT NULL REFERENCES projects(id),
  current    INTEGER,   -- 1 = on sale now, 0 = last known before it went off-market
  rooms      TEXT,
  area_min   REAL,
  area_max   REAL,
  usd_from   INTEGER,
  amd_from   INTEGER,
  usd_to     INTEGER,
  amd_to     INTEGER
);
CREATE INDEX ix_by_rooms ON project_prices_by_rooms(project_id);

CREATE TABLE project_prices_by_floor (
  project_id TEXT NOT NULL REFERENCES projects(id),
  current    INTEGER,
  floors     TEXT,
  rooms      TEXT,
  usd_m2     INTEGER,
  amd_m2     INTEGER
);
CREATE INDEX ix_by_floor ON project_prices_by_floor(project_id);

CREATE TABLE project_media (
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind       TEXT NOT NULL,  -- image | video
  seq        INTEGER,
  url        TEXT
);
CREATE INDEX ix_media ON project_media(project_id, kind);

CREATE TABLE project_contacts (
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind       TEXT NOT NULL,  -- phone | facebook | instagram | telegram | linkedin | youtube | whatsapp | tiktok
  value      TEXT
);
CREATE INDEX ix_contacts ON project_contacts(project_id);

CREATE TABLE project_working_hours (
  project_id TEXT NOT NULL REFERENCES projects(id),
  days       TEXT,   -- JSON array, e.g. ["Mo","Tu"]
  start_time TEXT,
  end_time   TEXT
);

CREATE TABLE project_notes (
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind       TEXT NOT NULL,  -- price_flag | info_missing | geo_support | geo_outlier | merged_id
  value      TEXT
);
CREATE INDEX ix_notes ON project_notes(project_id, kind);

CREATE TABLE developers (
  name                     TEXT PRIMARY KEY,
  projects                 INTEGER,
  score                    INTEGER,   -- 0-100
  grade                    TEXT,      -- A (best) .. E
  data                     TEXT,      -- full | limited: how much research backs the grade
  track_record             REAL,      -- score components, max 30/20/30/10/10
  delivery                 REAL,
  legal                    REAL,
  validation               REAL,
  transparency             REAL,
  role                     TEXT,      -- developer | contractor | agency ...
  confidence               TEXT,
  founded_year             INTEGER,
  court_total              INTEGER,   -- datalex.am case counts
  court_respondent         INTEGER,
  court_claimant           INTEGER,
  court_by_individuals     INTEGER,   -- respondent in cases filed by individuals (buyer disputes)
  court_bankruptcy         INTEGER,
  court_criminal           INTEGER,
  court_administrative     INTEGER,
  court_payment_order      INTEGER,
  court_since_2021         INTEGER,
  notes                    TEXT
);

CREATE TABLE developer_flags (
  developer TEXT NOT NULL REFERENCES developers(name),
  flag      TEXT
);
CREATE INDEX ix_dev_flags ON developer_flags(developer);

CREATE TABLE developer_entities (
  developer       TEXT NOT NULL REFERENCES developers(name),
  name_hy         TEXT,
  name_en         TEXT,
  tax_id          TEXT,
  form            TEXT,   -- LLC / CJSC / sole proprietor ...
  registered_year INTEGER,
  source_url      TEXT,
  registry_url    TEXT
);
CREATE INDEX ix_dev_entities ON developer_entities(developer);

CREATE TABLE developer_cases (
  developer   TEXT NOT NULL REFERENCES developers(name),
  case_number TEXT,
  tab         TEXT,   -- civil | bankruptcy | criminal | administrative | payment_order
  filed       TEXT,
  why         TEXT,
  url         TEXT    -- datalex.am deep link
);
CREATE INDEX ix_dev_cases ON developer_cases(developer);

CREATE TABLE developer_links (
  developer TEXT NOT NULL REFERENCES developers(name),
  kind      TEXT,   -- verify | news | positive | searched_name
  title     TEXT,
  url       TEXT,
  date      TEXT,
  summary   TEXT
);
CREATE INDEX ix_dev_links ON developer_links(developer, kind);

CREATE TABLE sources (
  name         TEXT PRIMARY KEY,
  kind         TEXT,   -- aggregator | developer | bank | agency ...
  projects     INTEGER,-- projects whose data came from this source
  in_registry  INTEGER,-- 1 = described in scraper/sources.json, 0 = seen in the data only
  crawler      TEXT,
  script       TEXT,
  method       TEXT,
  status       TEXT,   -- ok | degraded | blocked | dead | candidate
  last_crawled TEXT,
  notes        TEXT
);

CREATE TABLE snapshots (
  date          TEXT PRIMARY KEY,  -- meta.generated of that dataset
  origin        TEXT,     -- backfill (from git history) | build (manual) | refresh (scheduled workflow)
  commit_sha    TEXT,     -- commit the snapshot was taken from or built on
  project_count INTEGER,
  amd_per_usd   REAL
);

CREATE TABLE project_history (
  date             TEXT NOT NULL REFERENCES snapshots(date),
  project_id       TEXT NOT NULL,  -- id at that date; follow project_renames across merges
  usd_m2_min       REAL,
  usd_m2_max       REAL,
  stage            TEXT,
  price_confidence TEXT,
  kind             TEXT,
  region           TEXT,
  district         TEXT,
  developer        TEXT,
  grade            TEXT,
  PRIMARY KEY (date, project_id)
);
CREATE INDEX ix_history_project ON project_history(project_id, date);

CREATE TABLE project_renames (
  date   TEXT NOT NULL REFERENCES snapshots(date),  -- first snapshot without old_id
  old_id TEXT NOT NULL,
  new_id TEXT NOT NULL,  -- project that took over old_id's source URLs
  PRIMARY KEY (date, old_id)
);

CREATE TABLE connection_nodes (
  id                    TEXT PRIMARY KEY,  -- dev:<slug> | co:<tax id> | pe:<owner key>
  type                  TEXT,   -- developer | company | person
  label                 TEXT,
  tax_id                TEXT,
  status                TEXT,   -- companies: active | inactive in the state register
  form                  TEXT,
  registered            TEXT,
  address               TEXT,   -- legal address
  nace                  TEXT,
  director              TEXT,
  projects              INTEGER,-- developers: projects in the dataset
  grade                 TEXT,
  companies             INTEGER,-- people: companies they hold in the register
  bankruptcy            TEXT,   -- declared | self_declared | case
  bankruptcy_basis      TEXT,   -- what that status was derived from, or the hand-checked confirmation
  bankruptcy_confirmed  TEXT,   -- azdarar.am notice or other document confirming it, when one was found
  bankruptcy_cases      TEXT,   -- JSON [{case_number, claimant, respondent, filed, url}]
  component             INTEGER,-- connected cluster the node belongs to
  component_developers  INTEGER,
  url                   TEXT,   -- registry card / owner page
  sources               TEXT    -- JSON [{title, url}]
);
CREATE INDEX ix_conn_nodes_type ON connection_nodes(type);
CREATE INDEX ix_conn_nodes_component ON connection_nodes(component);

CREATE TABLE connection_edges (
  source   TEXT NOT NULL REFERENCES connection_nodes(id),
  target   TEXT NOT NULL REFERENCES connection_nodes(id),
  kind     TEXT,   -- entity | founder | director | address | family | family_lead | same_person
  label    TEXT,   -- share held, or how the two are tied
  detail   TEXT,
  evidence TEXT    -- link the developer → company match came from
);
CREATE INDEX ix_conn_edges_source ON connection_edges(source);
CREATE INDEX ix_conn_edges_target ON connection_edges(target);

CREATE VIEW v_bankruptcies AS
SELECT n.label AS company, n.tax_id, n.bankruptcy AS status, n.bankruptcy_basis AS basis,
       n.bankruptcy_confirmed AS confirmed, n.status AS registry_status,
       (SELECT GROUP_CONCAT(d.label, ', ') FROM connection_edges e JOIN connection_nodes d ON d.id = e.source
        WHERE e.target = n.id AND e.kind = 'entity') AS developers,
       n.bankruptcy_cases, n.url
FROM connection_nodes n WHERE n.bankruptcy IS NOT NULL;

CREATE VIEW v_projects AS
SELECT p.id, p.title, p.kind, p.stage, p.region, p.district, p.address, p.lat, p.lng,
       p.developer_group, p.developer_grade, p.completion_year,
       p.usd_m2_min, p.usd_from, p.price_confidence, p.discount_pct, p.sold_out, p.source_url
FROM projects p;

CREATE VIEW v_priced_apartments AS
SELECT * FROM projects
WHERE kind = 'Apartments' AND usd_m2_min IS NOT NULL;

CREATE VIEW v_district_prices AS
SELECT region, district,
       COUNT(*)            AS projects,
       MIN(usd_m2_min)     AS min_usd_m2,
       ROUND(AVG(usd_m2_min)) AS avg_usd_m2,
       MAX(usd_m2_min)     AS max_usd_m2
FROM v_priced_apartments
GROUP BY region, district
ORDER BY avg_usd_m2 DESC;

CREATE VIEW v_developer_stats AS
SELECT d.name, d.grade, d.score, d.projects,
       SUM(CASE WHEN p.stage IN ('in progress', 'just started') THEN 1 ELSE 0 END) AS building,
       SUM(CASE WHEN p.stage = 'finished' THEN 1 ELSE 0 END) AS finished,
       ROUND(AVG(p.usd_m2_min)) AS avg_usd_m2,
       d.court_by_individuals, d.court_bankruptcy
FROM developers d LEFT JOIN projects p ON p.developer_group = d.name
GROUP BY d.name
ORDER BY d.projects DESC;

CREATE VIEW v_sources AS
SELECT s.name, s.kind, s.projects, s.status, s.in_registry, s.last_crawled,
       (SELECT COUNT(*) FROM project_price_obs o WHERE o.source = s.name) AS price_observations,
       (SELECT COUNT(*) FROM project_geo_obs g WHERE g.source = s.name) AS geo_observations
FROM sources s ORDER BY s.projects DESC;

CREATE VIEW v_district_price_history AS
SELECT h.date, h.region, h.district, COUNT(*) AS projects, ROUND(AVG(h.usd_m2_min)) AS avg_usd_m2
FROM project_history h
WHERE h.kind = 'Apartments' AND h.usd_m2_min IS NOT NULL
GROUP BY h.date, h.region, h.district;

CREATE VIRTUAL TABLE project_search USING fts5(
  id UNINDEXED, title, title_am, title_ru, developer, address, district, region, description
);
`;

// ---------------------------------------------------------------- helpers
type Row = Record<string, unknown>;

/** SQLite has no boolean type: store 1/0 and keep NULL when the field is absent. */
export function b(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(truthy(value));
}

/** JSON text of a non-empty list/object, else NULL. */
export function js(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value) ? !value.length : typeof value === "object" && !Object.keys(value as object).length) return null;
  return pyDumps(value, { ensureAscii: false });
}

export function sub(record: Project, field: string, key: string): unknown {
  return (record[field] || {})[key] ?? null;
}

/** node:sqlite binds every JS number as REAL; integers go in as INTEGER, as Python's sqlite3 does. */
function bind(v: unknown): string | number | bigint | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return BigInt(v);
  if (typeof v === "number") return Number.isSafeInteger(v) ? BigInt(v) : v;
  if (typeof v === "string") return v;
  throw new TypeError(`cannot bind ${typeof v} value to SQLite`);
}

export function insert(db: DatabaseSync, table: string, rows: Row[]): void {
  const first = rows[0];
  if (!first) return;
  const cols = Object.keys(first);
  const stmt = db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
  for (const r of rows) stmt.run(...cols.map((c) => bind(r[c])));
}

// ---------------------------------------------------------------- rows
export function projectRow(p: Project, rep: Project | null | undefined): Row {
  return {
    id: p.id, title: p.title, title_full: p.title_full, title_am: p.title_am,
    title_ru: p.title_ru, kind: p.kind, status: p.status, stage: p.stage,
    stage_estimated: b(p.stage_estimated), progress_pct: p.progress_pct,
    sold_out: b(p.sold_out), region: p.region, district: p.district,
    address: p.address, address_am: p.address_am, sales_address: p.sales_address,
    source_region: p.source_region, source_district: p.source_district,
    lat: p.lat, lng: p.lng, elevation_m: p.elevation_m,
    geo_precision: p.geo_precision, geo_spread_m: p.geo_spread_m,
    location_note: p.location_note,
    location_verdict: sub(p, "location_check", "verdict"),
    location_evidence: sub(p, "location_check", "evidence"),
    location_evidence_url: sub(p, "location_check", "evidence_url"),
    location_notes: sub(p, "location_check", "notes"),
    developer: p.developer, developer_group: p.developer_group,
    developer_inferred: b(p.developer_inferred),
    developer_grade: (rep || {}).grade, developer_score: (rep || {}).score,
    developer_website: p.developer_website, developer_about: p.developer_about,
    completion: p.completion, completion_text: p.completion_text,
    completion_year: p.completion_year, start: p.start, floors: p.floors,
    min_area_m2: p.min_area_m2,
    usd_m2_min: p.usd_m2_min, usd_m2_max: p.usd_m2_max,
    amd_m2_min: p.amd_m2_min, amd_m2_max: p.amd_m2_max,
    usd_from: p.usd_from, amd_from: p.amd_from,
    last_known_usd_m2: p.last_known_usd_m2, last_known_amd_m2: p.last_known_amd_m2,
    currency_raw: p.currency_raw, price_updated: p.price_updated,
    income_tax_refund: b(p.income_tax_refund), price_confidence: p.price_confidence,
    price_verdict: sub(p, "price_verification", "verdict"),
    price_evidence_url: sub(p, "price_verification", "evidence_url"),
    price_evidence_text: sub(p, "price_verification", "evidence_text"),
    price_notes: sub(p, "price_verification", "notes"),
    bench_usd_m2: p.bench_usd_m2, bench_scope: p.bench_scope, bench_n: p.bench_n,
    discount_pct: p.discount_pct,
    stage_confidence: sub(p, "stage_check", "confidence"),
    stage_evidence: sub(p, "stage_check", "evidence"),
    stage_evidence_url: sub(p, "stage_check", "evidence_url"),
    stage_imagery: sub(p, "stage_check", "imagery"), stage_notes: sub(p, "stage_check", "notes"),
    info_score: p.info_score, description: p.description,
    description_site: p.description_site, email: p.email, website: p.website,
    contacts_via_developer: b(p.contacts_via_developer), popularity: p.popularity,
    source: p.source, source_url: p.source_url,
  };
}

/** Every one-to-many part of a project record, keyed by table name. */
export function childRows(p: Project): Record<string, Row[]> {
  const pid = p.id;
  const list = (v: unknown): Project[] => (v || []) as Project[];
  const rooms = ([[1, "prices_by_rooms"], [0, "last_known_prices_by_rooms"]] as const).flatMap(([current, field]) =>
    list(p[field]).map((r) => ({ project_id: pid, current, rooms: r.rooms, area_min: r.area_min,
      area_max: r.area_max, usd_from: r.usd_from, amd_from: r.amd_from, usd_to: r.usd_to, amd_to: r.amd_to })));
  const floors = ([[1, "prices_by_floor"], [0, "last_known_prices_by_floor"]] as const).flatMap(([current, field]) =>
    list(p[field]).map((r) => ({ project_id: pid, current, floors: r.floors, rooms: r.rooms,
      usd_m2: r.usd_m2, amd_m2: r.amd_m2 })));
  const media = [
    ...list(p.images).map((u, i) => ({ project_id: pid, kind: "image", seq: i, url: u })),
    ...list(p.videos).map((u, i) => ({ project_id: pid, kind: "video", seq: i, url: u })),
  ];
  const contacts = [
    ...list(p.phones).map((v) => ({ project_id: pid, kind: "phone", value: v })),
    ...Object.entries(p.social || {}).filter(([, v]) => truthy(v)).map(([k, v]) => ({ project_id: pid, kind: k, value: v })),
  ];
  const notes = ([["price_flag", "price_flags"], ["info_missing", "info_missing"], ["geo_support", "geo_support"],
    ["geo_outlier", "geo_outliers"], ["merged_id", "merged_ids"]] as const).flatMap(([kind, field]) =>
    list(p[field]).map((v) => ({ project_id: pid, kind, value: v })));
  return {
    project_sources: list(p.sources).map((s) => ({ project_id: pid, name: s.name, url: s.url,
      dead: s.dead, content: s.content, checked: s.checked })),
    project_price_obs: list(p.price_obs).map((o) => ({ project_id: pid, source: o.source, kind: o.kind, usd: o.usd,
      amd: o.amd, usd_m2: o.usd_m2, raw: o.raw, used: b(o.used), flags: js(o.flags) })),
    project_geo_obs: list(p.geo_obs).map((o) => ({ project_id: pid, source: o.source, lat: o.lat, lng: o.lng,
      address: o.address })),
    project_prices_by_rooms: rooms,
    project_prices_by_floor: floors,
    project_media: media,
    project_contacts: contacts,
    project_working_hours: list(p.working_hours).map((w) => ({ project_id: pid, days: js(w.days), start_time: w.startTime,
      end_time: w.endTime })),
    project_notes: notes,
  };
}

/** One row per normalized developer, with its reputation research spread over child tables. */
export function developerRows(projects: Project[]): [Row[], Record<string, Row[]>] {
  const reps = new Map<string, Project>();
  const counts = new Map<string, number>();
  for (const p of projects) {
    const name = p.developer_group || "Unknown developer";
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (truthy(p.developer_rep) && !reps.has(name)) reps.set(name, p.developer_rep);
  }
  const rows: Row[] = [];
  const flags: Row[] = [];
  const entities: Row[] = [];
  const cases: Row[] = [];
  const links: Row[] = [];
  const list = (v: unknown): Project[] => (v || []) as Project[];
  for (const [name, n] of [...counts].sort((a, c) => c[1] - a[1])) {
    const rep: Project = reps.get(name) || {};
    const comp: Project = rep.components || {};
    const res: Project = rep.research || {};
    const court: Project = res.court || {};
    rows.push({
      name, projects: n, score: rep.score, grade: rep.grade,
      data: rep.data, track_record: comp.track_record, delivery: comp.delivery,
      legal: comp.legal, validation: comp.validation, transparency: comp.transparency,
      role: res.role, confidence: res.confidence, founded_year: res.founded_year,
      court_total: court.total, court_respondent: court.respondent,
      court_claimant: court.claimant, court_by_individuals: court.respondent_by_individuals,
      court_bankruptcy: court.bankruptcy_as_debtor, court_criminal: court.criminal,
      court_administrative: court.administrative, court_payment_order: court.payment_order,
      court_since_2021: court.since_2021, notes: res.notes,
    });
    for (const f of list(rep.flags)) flags.push({ developer: name, flag: f });
    for (const e of list(res.legal_entities)) {
      entities.push({ developer: name, name_hy: e.name_hy, name_en: e.name_en,
        tax_id: e.tax_id, form: e.form, registered_year: e.registered_year,
        source_url: e.source_url, registry_url: e.registry_url });
    }
    for (const c of list(res.notable_cases)) {
      cases.push({ developer: name, case_number: c.case_number, tab: c.tab,
        filed: c.filed, why: c.why, url: c.url });
    }
    for (const l of list(res.verify_links)) {
      links.push({ developer: name, kind: "verify", title: l.title, url: l.url, date: null, summary: l.note });
    }
    for (const l of list(res.news_issues)) {
      links.push({ developer: name, kind: "news", title: l.title, url: l.url, date: l.date, summary: l.summary });
    }
    for (const l of list(res.positives)) {
      links.push({ developer: name, kind: "positive", title: l.title, url: l.url, date: null, summary: l.summary });
    }
    for (const s of list(res.searched_names)) {
      links.push({ developer: name, kind: "searched_name", title: s, url: null, date: null, summary: null });
    }
  }
  return [rows, { developer_flags: flags, developer_entities: entities, developer_cases: cases, developer_links: links }];
}

/**
 * The crawl registry, plus every source name that actually appears on a project.
 *
 * Most developer websites are crawled generically and are not described in sources.json, so they
 * would otherwise be missing from the table even though projects cite them.
 */
export function sourceRows(projects: Project[], sourcesPath: string = SOURCES_JSON): Row[] {
  const used = new Map<string, number>();
  for (const p of projects) {
    const names = new Set<string>();
    for (const s of p.sources || []) if (s.name) names.add(s.name);
    for (const name of names) used.set(name, (used.get(name) ?? 0) + 1);
  }
  const registry: Project[] = existsSync(sourcesPath) ? JSON.parse(readFileSync(sourcesPath, "utf8")).sources ?? [] : [];
  const rows: { name: string; projects: number; [k: string]: unknown }[] = registry.map((s) => ({
    name: s.name, kind: s.kind, projects: used.get(s.name) ?? 0, in_registry: 1,
    crawler: s.crawler, script: s.script, method: s.method,
    status: s.status, last_crawled: s.last_crawled, notes: s.notes,
  }));
  const known = new Set(rows.map((r) => r.name));
  for (const [name, n] of [...used].sort((a, c) => pyCompare(a[0], c[0]))) {
    if (known.has(name)) continue;
    rows.push({ name, kind: "developer site", projects: n, in_registry: 0, crawler: null,
      script: null, method: null, status: null, last_crawled: null, notes: null });
  }
  return rows.sort((a, c) => c.projects - a.projects || pyCompare(a.name, c.name));
}

/** Ownership graph from web/data/connections.json (empty when it has not been built yet). */
export function connectionRows(path: string = CONNECTIONS_JSON): [Row[], Row[]] {
  if (!existsSync(path)) return [[], []];
  const graph = JSON.parse(readFileSync(path, "utf8")) as { nodes: Project[]; edges: Project[] };
  const nodes = graph.nodes.map((n) => ({
    id: n.id, type: n.type, label: n.label, tax_id: n.tax_id,
    status: n.status, form: n.form, registered: n.registered,
    address: n.address, nace: n.nace, director: n.director,
    projects: n.projects, grade: n.grade, companies: n.companies,
    bankruptcy: (n.bankruptcy || {}).status,
    bankruptcy_basis: (n.bankruptcy || {}).basis,
    bankruptcy_confirmed: (n.bankruptcy || {}).confirmed_by,
    bankruptcy_cases: js((n.bankruptcy || {}).cases),
    component: n.component, component_developers: n.component_developers,
    url: ((n.sources || [{}])[0] || {}).url, sources: js(n.sources),
  }));
  const edges = graph.edges.map((e) => ({ source: e.source, target: e.target, kind: e.kind,
    label: e.label, detail: e.detail, evidence: e.evidence }));
  return [nodes, edges];
}

export function metaRows(meta: Project, projects: Project[]): Row[] {
  const text = (v: unknown): string | null =>
    v !== null && typeof v === "object" ? js(v) : typeof v === "number" ? pyDumps(v) : pyStr(v);
  const rows: Row[] = Object.entries(meta).map(([key, v]) => ({ key, value: text(v) }));
  rows.push({ key: "project_count", value: String(projects.length) });
  return rows;
}

// ---------------------------------------------------------------- build
export function build(out: string, paths: Paths = PATHS): DatabaseSync {
  const data = JSON.parse(readFileSync(paths.projects, "utf8"));
  const projects: Project[] = data.projects;
  mkdirSync(dirname(out), { recursive: true });
  if (existsSync(out)) unlinkSync(out);
  const db = new DatabaseSync(out);
  db.exec(SCHEMA);
  db.exec("BEGIN");

  const reps = new Map<string, Project>();
  for (const p of projects) if (truthy(p.developer_rep)) reps.set(p.developer_group, p.developer_rep);
  insert(db, "meta", metaRows(data.meta, projects));
  insert(db, "projects", projects.map((p) => projectRow(p, reps.get(p.developer_group))));
  const children = new Map<string, Row[]>();
  for (const p of projects) {
    for (const [table, rows] of Object.entries(childRows(p))) {
      const all = children.get(table);
      if (all) all.push(...rows);
      else children.set(table, [...rows]);
    }
  }
  for (const [table, rows] of children) insert(db, table, rows);

  const [devRows, devChildren] = developerRows(projects);
  insert(db, "developers", devRows);
  for (const [table, rows] of Object.entries(devChildren)) insert(db, table, rows);
  insert(db, "sources", sourceRows(projects, paths.sources));
  const [snaps, histRows, renamed] = history.tableRows(history.load(paths.history));
  insert(db, "snapshots", snaps);
  insert(db, "project_history", histRows);
  insert(db, "project_renames", renamed);
  const [connNodes, connEdges] = connectionRows(paths.connections);
  insert(db, "connection_nodes", connNodes);
  insert(db, "connection_edges", connEdges);

  const search = db.prepare(
    "INSERT INTO project_search (id, title, title_am, title_ru, developer, address, district, region, description)" +
    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const p of projects) {
    search.run(...[p.id, p.title, p.title_am, p.title_ru, p.developer_group, p.address, p.district, p.region, p.description].map(bind));
  }
  db.exec("COMMIT");
  db.exec("VACUUM");
  return db;
}

export function counts(db: DatabaseSync): [string, number][] {
  const tables = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'" +
    " AND name NOT LIKE 'project_search%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  return tables.map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]);
}

/** Refresh the row-count block in db.md between the <!-- counts --> markers. */
export function updateDocs(doc: string, rows: Iterable<[string, number]>, generated: string): void {
  if (!existsSync(doc)) return;
  const table = ["| Table | Rows |", "| --- | ---: |", ...[...rows].map(([t, n]) => `| \`${t}\` | ${n.toLocaleString("en-US")} |`)];
  const body = `<!-- counts -->\n_Data generated ${generated}._\n\n` + table.join("\n") + "\n<!-- /counts -->";
  const text = readFileSync(doc, "utf8");
  const start = text.indexOf("<!-- counts -->");
  const end = text.indexOf("<!-- /counts -->");
  if (start === -1 || end === -1) return;
  writeFileSync(doc, text.slice(0, start) + body + text.slice(end + "<!-- /counts -->".length), "utf8");
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let out: string;
  try {
    const { values } = parseArgs({ args: argv, options: { out: { type: "string", default: DEFAULT_OUT } } });
    out = values.out!;
  } catch (e) {
    process.stderr.write(`usage: export_db.ts [--out FILE]\nerror: ${(e as Error).message}\n`);
    return 2;
  }
  const db = build(out);
  const rows = counts(db);
  const generated = (db.prepare("SELECT value FROM meta WHERE key = 'generated'").get() as { value: string }).value;
  db.close();
  updateDocs(join(dirname(out), "db.md"), rows, generated);
  console.log(`${out} (${(statSync(out).size / 1e6).toFixed(1)} MB)`);
  for (const [table, n] of rows) console.log(`  ${table.padEnd(26)} ${n.toLocaleString("en-US").padStart(7)}`);
  return 0;
}

if (import.meta.main) process.exitCode = main();
