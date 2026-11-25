import { t, tv, compareText } from "./i18n.ts";
import { displayTitle } from "./util.ts";
import type { Project } from "./types.ts";

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;

export interface Filters {
  q: string; region: string; district: string; dev: string; kind: string; status: string;
  pmin: number | null; pmax: number | null; budget: number | null; year: number | null;
  deal: boolean; priced: boolean; tax: boolean; inView: boolean; sort: string;
  info: number | null; source: string; hideSold: boolean; precise: boolean; grade: string; clean: boolean;
}
type Bounds = { contains: (lngLat: [number, number]) => boolean } | null;
type FieldKey = keyof Filters;

const FIELDS: Record<FieldKey, string> = {
  q: "q", region: "f-region", district: "f-district", dev: "f-dev", kind: "f-kind", status: "f-status",
  pmin: "f-pmin", pmax: "f-pmax", budget: "f-budget", year: "f-year",
  deal: "f-deal", priced: "f-priced", tax: "f-tax", inView: "f-view", sort: "sort",
  info: "f-info", source: "f-source", hideSold: "f-hidesold", precise: "f-precise", grade: "f-grade", clean: "f-clean",
};

const universe: { values: Record<string, string[]>; devOrder: string[] } = { values: {}, devOrder: [] };

interface SelectFacet { all: string; values: (p: Project) => (string | null | undefined)[]; label?: (v: string) => string }
const SELECT_FACETS: Record<string, SelectFacet> = {
  region: { all: "filters.all_regions", values: (p) => [p.region], label: (v) => tv("region", v) },
  district: { all: "filters.all_districts", values: (p) => [p.district], label: (v) => tv("district", v) },
  dev: { all: "filters.all_developers", values: (p) => [p.developer_group] },
  kind: { all: "common.any", values: (p) => [p.kind], label: (v) => tv("kind", v) },
  source: { all: "filters.all_sources", values: (p) => (p.sources || []).map((x) => x.name) },
};
const facetLabel = (key: string, v: string) => (SELECT_FACETS[key]!.label ? SELECT_FACETS[key]!.label(v) : v);
interface StaticFacet { match: (p: Project, v: string) => boolean; dynamicValues?: boolean }
const STATIC_FACETS: Record<string, StaticFacet> = {
  status: { match: (p, v) => p.stage === v },
  year: { match: (p, v) => p.completion_year != null && p.completion_year <= Number(v), dynamicValues: true },
  info: { match: (p, v) => p.info_score >= Number(v) },
  grade: { match: (p, v) => !!p.developer_rep && p.developer_rep.grade <= v },
};
const CHECK_FACETS: FieldKey[] = ["deal", "priced", "tax", "inView", "hideSold", "precise", "clean"];
const EMPTY: Record<string, string | null> = { region: "", district: "", dev: "", kind: "", status: "", source: "", grade: "", year: null, info: null, pmin: null, pmax: null, budget: null };

/** Remember every possible option value (dataset order) so facets can be rebuilt with live counts. */
export function initFilterOptions(projects: Project[]) {
  for (const [key, facet] of Object.entries(SELECT_FACETS)) {
    const set = new Set<string>();
    for (const p of projects) for (const v of facet.values(p)) if (v) set.add(v);
    universe.values[key] = [...set].sort((a, b) => compareText(facetLabel(key, a), facetLabel(key, b)));
  }
  const years = [...new Set(projects.map((p) => p.completion_year).filter(Boolean))].sort();
  const yearSel = $<HTMLSelectElement>(FIELDS.year);
  yearSel.innerHTML = "";
  yearSel.append(new Option(t("common.any"), ""));
  for (const y of years) yearSel.append(new Option(String(y), String(y)));
  for (const key of CHECK_FACETS) {
    const label = $(FIELDS[key]).closest("label")!;
    if (!label.querySelector(".fcount")) label.insertAdjacentHTML("beforeend", ` <span class="fcount"></span>`);
  }
}

function withoutFacet(f: Filters, key: string): Filters {
  const g: Record<string, unknown> = { ...f };
  g[key] = key in EMPTY ? EMPTY[key] : false;
  return g as unknown as Filters;
}

function rebuildSelect(key: string, counts: Map<string, number>) {
  const el = $<HTMLSelectElement>(FIELDS[key as FieldKey]);
  const current = el.value;
  el.innerHTML = "";
  el.append(new Option(t(SELECT_FACETS[key]!.all), ""));
  for (const v of universe.values[key]!) {
    const n = counts.get(v) || 0;
    if (!n && v !== current) continue;
    el.append(new Option(`${facetLabel(key, v)} (${n})`, v));
  }
  el.value = current;
}

/**
 * Faceted counts: every option shows how many projects would match if it were chosen together with
 * all OTHER active filters; options that would yield nothing are hidden (the current choice is kept).
 * @param projects all projects
 * @param f current filters
 * @param bounds viewport (for "only in map view")
 */
export function refreshFacets(projects: Project[], f: Filters, bounds: Bounds) {
  for (const [key, facet] of Object.entries(SELECT_FACETS)) {
    const pool = applyFilters(projects, withoutFacet(f, key), bounds);
    const counts = new Map<string, number>();
    for (const p of pool) for (const v of new Set(facet.values(p))) if (v) counts.set(v, (counts.get(v) || 0) + 1);
    rebuildSelect(key, counts);
  }
  for (const [key, facet] of Object.entries(STATIC_FACETS)) {
    const pool = applyFilters(projects, withoutFacet(f, key), bounds);
    for (const opt of $<HTMLSelectElement>(FIELDS[key as FieldKey]).options) {
      if (!opt.dataset.label) opt.dataset.label = opt.textContent;
      if (!opt.value) {
        opt.textContent = `${opt.dataset.label} (${pool.length})`;
        continue;
      }
      const n = pool.filter((p) => facet.match(p, opt.value)).length;
      opt.textContent = `${opt.dataset.label} (${n})`;
      opt.hidden = n === 0 && opt.value !== $(FIELDS[key as FieldKey]).value;
    }
  }
  for (const key of CHECK_FACETS) {
    const n = applyFilters(projects, { ...withoutFacet(f, key), [key]: true }, bounds).length;
    const box = $(FIELDS[key]);
    box.closest("label")!.querySelector(".fcount")!.textContent = `(${n})`;
    box.disabled = n === 0 && !box.checked;
  }
}

function filterLabel(el: HTMLInputElement | HTMLSelectElement) {
  if (el.id === FIELDS.q) return `${t("filters.search")}: ${el.value.trim()}`;
  const label = el.closest("label")!;
  const text = label.querySelector(":scope > [data-i18n]")?.textContent!.trim() || "";
  if (el.type === "checkbox") return text;
  const shown = el.tagName === "SELECT" ? (el as HTMLSelectElement).selectedOptions[0]?.textContent!.replace(/\s*\(\d+\)$/, "") : el.value;
  return `${text}: ${shown}`;
}

function clearField(el: HTMLInputElement) {
  if (el.type === "checkbox") el.checked = false; else el.value = "";
}

/**
 * Highlight changed filters and list them as removable chips.
 * @param f
 * @param onClear called after a filter was cleared
 * @param chipsEl container for active-filter chips
 */
export function markChangedFilters(f: Filters, onClear: (key: string) => void, chipsEl?: HTMLElement) {
  const chips: { key: FieldKey; text: string }[] = [];
  for (const [key, id] of Object.entries(FIELDS)) {
    if (key === "sort") continue;
    const el = $(id);
    const label = el.closest("label");
    const active = el.type === "checkbox" ? el.checked : el.value.trim() !== "";
    label?.classList.toggle("changed", active);
    if (active) chips.push({ key: key as FieldKey, text: filterLabel(el) });
  }
  if (!chipsEl) return;
  chipsEl.hidden = !chips.length;
  chipsEl.replaceChildren(...chips.map(({ key, text }) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "fchip";
    chip.title = t("filters.remove");
    chip.setAttribute("aria-label", t("filters.remove_named", { name: text }));
    chip.innerHTML = `<span></span><i aria-hidden="true">×</i>`;
    chip.firstChild!.textContent = text;
    chip.addEventListener("click", () => { clearField($(FIELDS[key])); onClear(key); });
    return chip;
  }));
}

export function readFilters(): Filters {
  const v = (k: FieldKey) => $(FIELDS[k]).value.trim();
  const n = (k: FieldKey) => (v(k) === "" ? null : Number(v(k)));
  const c = (k: FieldKey) => $(FIELDS[k]).checked;
  return {
    q: v("q").toLowerCase(), region: v("region"), district: v("district"), dev: v("dev"), kind: v("kind"),
    status: v("status"), pmin: n("pmin"), pmax: n("pmax"), budget: n("budget"), year: n("year"),
    deal: c("deal"), priced: c("priced"), tax: c("tax"), inView: c("inView"), sort: v("sort"),
    info: n("info"), source: v("source"), hideSold: c("hideSold"), precise: c("precise"), grade: v("grade"), clean: c("clean"),
  };
}

const DEFAULT_SORT = "deal";
const SELECT_ACTIVE = ["region", "district", "dev", "kind", "status", "source", "grade"] as const;
const NUMBER_ACTIVE = ["pmin", "pmax", "budget", "year", "info"] as const;
const CHECK_ACTIVE = ["deal", "priced", "tax", "inView", "hideSold", "precise", "clean"] as const;

/** Keys of the filters that are switched on (the search text and the sort order are not counted). */
export function activeFilterKeys(f: Filters): FieldKey[] {
  return [
    ...SELECT_ACTIVE.filter((k) => f[k]),
    ...NUMBER_ACTIVE.filter((k) => f[k] != null),
    ...CHECK_ACTIVE.filter((k) => f[k]),
  ];
}

export function activeFilterCount(f: Filters) {
  return activeFilterKeys(f).length;
}

/** Raw values of the filter controls that differ from their empty state, keyed by filter field (for the URL). */
export function filterFields(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, id] of Object.entries(FIELDS)) {
    const el = $(id);
    const value = el.type === "checkbox" ? (el.checked ? "1" : "") : el.value.trim();
    if (value && !(key === "sort" && value === DEFAULT_SORT)) out[key] = value;
  }
  return out;
}

/**
 * Put values read from the URL into the filter controls (every other control is emptied). Select
 * values the dataset does not contain are skipped, so a stale link cannot leave a filter that matches nothing.
 */
export function setFilterValues(values: Record<string, string>) {
  resetFilters();
  $<HTMLSelectElement>(FIELDS.sort).value = DEFAULT_SORT;
  for (const [key, value] of Object.entries(values)) {
    const el = $(FIELDS[key as FieldKey]);
    if (!el) continue;
    if (key === "sort") { if ([...(el as unknown as HTMLSelectElement).options].some((o) => o.value === value)) el.value = value; continue; }
    if (el.type === "checkbox") { el.checked = value === "1"; continue; }
    if (key in universe.values) {
      if (!universe.values[key]!.includes(value)) continue;
      const select = el as unknown as HTMLSelectElement;
      if (![...select.options].some((o) => o.value === value)) select.append(new Option(value, value));
    }
    el.value = value;
    if (key in universe.values && el.value !== value) el.value = "";
  }
}

export function resetFilters() {
  for (const [k, id] of Object.entries(FIELDS)) {
    const el = $(id);
    if (k === "sort") continue;
    if (el.type === "checkbox") el.checked = false; else el.value = "";
  }
}

export function setDeveloperFilter(name: string) {
  $(FIELDS.dev).value = name;
}

/**
 * Filter projects. Price filters are always in USD per m² (converted at build time).
 * @param projects
 * @param f
 * @param bounds map viewport
 */
export function applyFilters(projects: Project[], f: Filters, bounds: Bounds) {
  const terms = f.q.split(/\s+/).filter(Boolean);
  return projects.filter((p) => {
    if (terms.length && !terms.every((t) => p._search.includes(t))) return false;
    if (f.region && p.region !== f.region) return false;
    if (f.district && p.district !== f.district) return false;
    if (f.dev && p.developer_group !== f.dev) return false;
    if (f.kind && p.kind !== f.kind) return false;
    if (f.status && p.stage !== f.status) return false;
    if (f.pmin != null && !(p.usd_m2_min! >= f.pmin)) return false;
    if (f.pmax != null && !(p.usd_m2_min != null && p.usd_m2_min <= f.pmax)) return false;
    if (f.budget != null && !(p.usd_from != null && p.usd_from <= f.budget)) return false;
    if (f.year != null && !(p.completion_year != null && p.completion_year <= f.year)) return false;
    if (f.deal && !(p.discount_pct! > 0)) return false;
    if (f.priced && p.usd_m2_min == null && p.usd_from == null) return false;
    if (f.tax && !p.income_tax_refund) return false;
    if (f.info != null && !(p.info_score >= f.info)) return false;
    if (f.source && !(p.sources || []).some((s) => s.name === f.source)) return false;
    if (f.hideSold && p.sold_out) return false;
    if (f.precise && (p.geo_precision === "district" || p.geo_precision === "city")) return false;
    if (f.grade && !(p.developer_rep && p.developer_rep.grade <= f.grade)) return false;
    if (f.clean && (p.developer_rep?.flags || []).some((x: string) => /bankruptcy|criminal|lawsuit|negative news/.test(x))) return false;
    if (f.inView && bounds && !bounds.contains([p.lng, p.lat])) return false;
    return true;
  });
}

const nullsLast = <T>(a: T | null | undefined, b: T | null | undefined, cmp: (a: T, b: T) => number) =>
  Number(a == null) - Number(b == null) || (a == null ? 0 : cmp(a, b!));

const SORTS: Record<string, (a: Project, b: Project) => number> = {
  deal: (a, b) => nullsLast(a.discount_pct, b.discount_pct, (x, y) => y - x),
  ppm: (a, b) => nullsLast(a.usd_m2_min, b.usd_m2_min, (x, y) => x - y),
  from: (a, b) => nullsLast(a.usd_from, b.usd_from, (x, y) => x - y),
  soon: (a, b) => nullsLast(a.completion, b.completion, (x, y) => x.localeCompare(y)),
  pop: (a, b) => nullsLast(a.popularity, b.popularity, (x, y) => y - x),
  name: (a, b) => compareText(displayTitle(a), displayTitle(b)),
  rep: (a, b) => nullsLast(a.developer_rep?.score, b.developer_rep?.score, (x, y) => y - x),
  info: (a, b) => nullsLast(a.info_score, b.info_score, (x, y) => y - x),
};

export function sortProjects(list: Project[], key: string) {
  return [...list].sort((a, b) => (SORTS[key] || SORTS.deal!)(a, b) || compareText(displayTitle(a), displayTitle(b)));
}

export const FILTER_IDS = FIELDS;
