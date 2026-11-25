/**
 * Shareable page state in the URL fragment: filters, selected project, map/list view and currency
 * (the language stays in ?lang=). Pure parse/serialise functions; main.ts applies the result.
 *
 * Fragment shape: `#p=<id>&view=list&cur=AMD&status=finished&pmax=1500&deal=1&q=...`. Filter keys are
 * the `Filters` field names, so older `#dev=<name>` links keep working. Anything that does not
 * validate is dropped instead of failing.
 */

export type View = "map" | "list";
export type Currency = "USD" | "AMD";

export interface UrlState {
  /** Selected project id, or null. */
  p: string | null;
  view: View;
  cur: Currency;
  /** Filter field key -> raw field value ("1" for a ticked checkbox); only fields that differ from "empty". */
  fields: Record<string, string>;
}

const MAX_TEXT = 160;
const TEXT_KEYS = ["q", "region", "district", "dev", "kind", "source"] as const;
const NUMBER_KEYS = ["pmin", "pmax", "budget", "year"] as const;
const CHECK_KEYS = ["deal", "priced", "tax", "inView", "hideSold", "precise", "clean"] as const;
const ENUMS: Record<string, readonly string[]> = {
  status: ["finished", "in progress", "just started", "not started", "stalled", "unknown"],
  grade: ["A", "B", "C"],
  info: ["70", "80", "90"],
  sort: ["deal", "ppm", "from", "soon", "rep", "info", "pop", "name"],
};

/** Every filter key the fragment may carry (the `sort` key is part of `fields` too). */
export const URL_FIELD_KEYS: readonly string[] = [...TEXT_KEYS, ...NUMBER_KEYS, ...CHECK_KEYS, ...Object.keys(ENUMS)];

/** Whether one raw value is acceptable for a filter field. */
export function validField(key: string, value: string): boolean {
  if ((TEXT_KEYS as readonly string[]).includes(key)) return value.trim() !== "" && value.length <= MAX_TEXT;
  if ((NUMBER_KEYS as readonly string[]).includes(key)) return /^\d{1,9}$/.test(value);
  if ((CHECK_KEYS as readonly string[]).includes(key)) return value === "1";
  return ENUMS[key]?.includes(value) ?? false;
}

/**
 * Read the page state from a URL fragment (with or without the leading "#").
 * @example parseHash("#p=a-1&pmax=1500&bogus=1&grade=Z").fields // { pmax: "1500" }
 */
export function parseHash(hash: string): UrlState {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const fields: Record<string, string> = {};
  for (const key of URL_FIELD_KEYS) {
    const value = params.get(key);
    if (value != null && validField(key, value)) fields[key] = value;
  }
  const p = params.get("p");
  return {
    p: p && p.length <= MAX_TEXT ? p : null,
    view: params.get("view") === "list" ? "list" : "map",
    cur: params.get("cur") === "AMD" ? "AMD" : "USD",
    fields,
  };
}

/**
 * Serialise the page state; defaults (map view, USD, empty filters, default sort) are omitted so a
 * pristine page has an empty fragment.
 * @example buildHash({ p: null, view: "list", cur: "USD", fields: { deal: "1" } }) // "#view=list&deal=1"
 */
export function buildHash(state: UrlState): string {
  const params = new URLSearchParams();
  if (state.p) params.set("p", state.p);
  if (state.view === "list") params.set("view", "list");
  if (state.cur === "AMD") params.set("cur", "AMD");
  for (const key of URL_FIELD_KEYS) {
    const value = state.fields[key];
    if (value == null || !validField(key, value)) continue;
    if (key === "sort" && value === "deal") continue;
    params.set(key, value);
  }
  const s = params.toString();
  return s ? `#${s}` : "";
}
