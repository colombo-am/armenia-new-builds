/**
 * Cross-check price-per-m² observations from every source and pick a consensus value.
 *
 * Each project accumulates `price_obs` entries (one per source figure):
 *     {source, kind: "m2"|"implied", usd: number|null, amd: number|null, raw: string|null}
 * `reconcile()` converts, validates, clusters them and writes:
 *     usd_m2_min / amd_m2_min (consensus), price_confidence, price_flags, price_obs (annotated)
 */
import { median, pyCompare, pyRound } from "./pycompat.ts";
import { truthy } from "./textutil.ts";

/** A project record: loose JSON as the dataset keeps it. */
export type Project = Record<string, any>;
export type Obs = Record<string, any>;

/** plausible new-build range in Armenia (2026) */
export const MIN_USD_M2 = 350;
export const MAX_USD_M2 = 9000;
/** AMD/USD pair must be within ±25 % of the reference rate */
export const RATE_TOLERANCE = 0.25;
/** observations within ±20 % of each other agree */
export const AGREE = 0.20;
/** Reliability/freshness weights: live unit-level catalogs and developer sites > maintained aggregators > stale directories. */
export const SOURCE_WEIGHT: Record<string, number> = {
  "myhome.am": 3, "redgroup.am": 3, "redinvest.am": 3, "karucapatoxic.am": 2, "citynest.am": 2,
  "novostroiki-yerevan.com": 1.5, "ar-go.am": 1.5, "acba.am": 1.5, "dignisi.am": 1, "yerevan.etagi.com": 1,
  "ac-box.com": 1, "geoln.com": 0.5, "construction.am": 0.5,
};
export const DEVELOPER_SITE_WEIGHT = 2.5;
export const SOURCE_FAMILY: Record<string, string> = { "redinvest.am": "redgroup.am" };

type Pair = [number, Obs];

/** Python `f"{x:.0f}"` (ties to even on the binary value). */
const fmt0 = (x: number): string => pyRound(x).toFixed(0);
const get = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

export function weight(source: string): number {
  return get(SOURCE_WEIGHT, source) ?? DEVELOPER_SITE_WEIGHT;
}

export function family(source: string): string {
  return get(SOURCE_FAMILY, source) ?? source;
}

function score(group: Pair[]): number {
  const best = new Map<string, number>();
  for (const [, o] of group) {
    const fam = family(o["source"]);
    best.set(fam, Math.max(best.get(fam) ?? 0, weight(o["source"])));
  }
  let total = 0;
  for (const w of best.values()) total += w;
  return total;
}

function weightedMedian(group: Pair[]): number {
  const rows: [number, number][] = group.map(([v, o]) => [v, weight(o["source"])]);
  rows.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let half = 0;
  for (const [, w] of rows) half += w;
  half /= 2;
  let acc = 0;
  for (const [v, w] of rows) {
    acc += w;
    if (acc >= half) return v;
  }
  return rows[rows.length - 1]![0];
}

/** A positive number from a number or a string such as "1 200,5 $"; null otherwise. */
export function num(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "number") return v > 0 ? v : null;
  const m = /[0-9][0-9\s,]*\.?[0-9]*/u.exec(String(v));
  if (!m) return null;
  const f = Number(m[0].replaceAll(" ", "").replaceAll(",", ""));
  return Number.isNaN(f) || !f || f < 0 ? null : f;
}

export interface ObservationOptions {
  usd?: unknown;
  amd?: unknown;
  raw?: string | null;
  kind?: string;
}

export function observation(source: string, { usd = null, amd = null, raw = null, kind = "m2" }: ObservationOptions = {}): Obs | null {
  const u = num(usd);
  const a = num(amd);
  if (u === null && a === null) return null;
  return { source, kind, usd: u, amd: a, raw };
}

/** Per-m² price implied by an apartment's total price and its area. */
export function impliedObservation(source: string, total: unknown, area: unknown, currency: string | null | undefined,
  { raw = null }: { raw?: string | null } = {}): Obs | null {
  const t = num(total);
  const a = num(area);
  if (!t || !a || a < 15 || a > 1000) return null;
  const perM2 = t / a;
  const cur = (currency || "").toUpperCase();
  if (cur === "USD" || (!cur && perM2 < 20000)) return observation(source, { usd: perM2, raw, kind: "implied" });
  return observation(source, { amd: perM2, raw, kind: "implied" });
}

/** Resolve one observation to USD/m² (or a list of candidates when ambiguous), noting inconsistencies. */
function toUsd(o: Obs, rate: number): [number | number[] | null, string[]] {
  const flags: string[] = [];
  let usd: number | null = o["usd"] ?? null;
  let amd: number | null = o["amd"] ?? null;
  if (amd !== null && amd < 20000) { // USD value stored in the AMD field
    usd = truthy(usd) ? usd : amd;
    amd = null;
    flags.push("amd field held a USD value");
  }
  if (usd !== null && usd > 20000) { // AMD value stored in the USD field
    amd = truthy(amd) ? amd : usd;
    usd = null;
    flags.push("usd field held an AMD value");
  }
  const fromAmd = truthy(amd) ? amd! / rate : null;
  if (truthy(usd) && fromAmd !== null) {
    const ratio = amd! / usd!;
    if (Math.abs(ratio / rate - 1) > RATE_TOLERANCE) {
      flags.push(`USD ${fmt0(usd!)} and AMD ${fmt0(amd!)} disagree (implied rate ${fmt0(ratio)})`);
      const plausible = [usd!, fromAmd].filter((v) => MIN_USD_M2 <= v && v <= MAX_USD_M2);
      if (plausible.length === 1) return [plausible[0]!, flags];
      return [plausible.length ? plausible : null, flags];
    }
    return [usd, flags];
  }
  const value = truthy(usd) ? usd : fromAmd;
  if (value !== null && !(MIN_USD_M2 <= value && value <= MAX_USD_M2)) {
    // common unit slips: thousands of AMD ("489" meaning 489,000 ֏) or per-apartment totals
    if (amd === null && usd !== null && MIN_USD_M2 <= (usd * 1000) / rate && (usd * 1000) / rate <= MAX_USD_M2 && usd < MIN_USD_M2) {
      flags.push(`${fmt0(usd)} looks like thousands of AMD`);
      return [(usd * 1000) / rate, flags];
    }
    flags.push(`${fmt0(value)} $/m² outside plausible range`);
    return [null, flags];
  }
  return [value, flags];
}

/** Group of observations agreeing within AGREE that carries the most source weight. */
function cluster(values: Pair[]): Pair[] {
  let best: Pair[] = [];
  for (const [v] of values) {
    const group = values.filter(([x]) => Math.abs(x / v - 1) <= AGREE);
    if (score(group) > score(best)) best = group;
  }
  return best;
}

const sortedFlags = (obs: Obs[]): string[] => [...new Set(obs.flatMap((o) => o["flags"] as string[]))].sort(pyCompare);

export interface ReconcileOptions {
  isHouse?: boolean;
}

/** Annotate `p.price_obs` and set the consensus price, confidence and flags on the project in place. */
export function reconcile(p: Project, rate: number, _options: ReconcileOptions = {}): void {
  const obs: Obs[] = (truthy(p["price_obs"]) ? p["price_obs"] : []).filter((o: unknown) => truthy(o));
  const resolved: Pair[] = [];
  const ambiguous: [number[], Obs][] = [];
  for (const o of obs) {
    const [usd, flags] = toUsd(o, rate);
    o["flags"] = flags;
    if (Array.isArray(usd)) {
      ambiguous.push([usd, o]);
      continue;
    }
    o["usd_m2"] = truthy(usd) ? pyRound(usd!) : null;
    if (truthy(usd)) resolved.push([usd!, o]);
  }
  for (const [candidates, o] of ambiguous) {
    // a self-contradictory USD/AMD pair: keep whichever figure the other sources support, else the AMD one
    const anchor = resolved.length ? median(resolved.map(([v]) => v)) : null;
    let pick: number;
    if (truthy(anchor)) {
      pick = candidates[0]!;
      let bestDist = Math.abs(pick / anchor! - 1);
      for (const c of candidates.slice(1)) {
        const d = Math.abs(c / anchor! - 1);
        if (d < bestDist) [pick, bestDist] = [c, d];
      }
    } else {
      pick = o["amd"] / rate;
    }
    if (truthy(anchor) && Math.abs(pick / anchor! - 1) > 0.35) {
      o["usd_m2"] = null;
      o["flags"].push("neither figure matches other sources — ignored");
      continue;
    }
    o["usd_m2"] = pyRound(pick);
    o["flags"].push(`resolved to $${fmt0(pick)}/m²` + (truthy(anchor) ? " (matches other sources)" : " (AMD figure)"));
    resolved.push([pick, o]);
  }
  p["price_obs"] = obs;
  if (!resolved.length) {
    p["usd_m2_min"] = p["amd_m2_min"] = null;
    p["usd_m2_max"] = p["amd_m2_max"] = null;
    p["price_confidence"] = !obs.length ? "none" : "rejected";
    p["price_flags"] = sortedFlags(obs);
    return;
  }
  const stated = resolved.filter(([, o]) => o["kind"] === "m2");
  const group = stated.length ? cluster(stated) : cluster(resolved);
  const base = median(group.map(([v]) => v));
  // apartment-derived figures confirm the cluster when roughly in line (the cheapest unit is rarely on the cheapest floor)
  group.push(...resolved.filter(([v, o]) => o["kind"] === "implied" && 0.8 <= v / base && v / base <= 1.6));
  const inGroup = (o: Obs) => group.some(([, c]) => c === o);
  const distinctSources = new Set(group.map(([, o]) => family(o["source"])));
  const statedInGroup = group.filter(([, o]) => o["kind"] === "m2");
  const consensus = weightedMedian(statedInGroup.length ? statedInGroup : group);
  const outliers = resolved.filter(([, o]) => !inGroup(o)).map(([, o]) => o);
  const flags = sortedFlags(obs);
  for (const o of outliers) flags.push(`${o["source"]}: $${o["usd_m2"]}/m² disagrees with consensus $${fmt0(consensus)}`);
  const support = score(group);
  const conflict = score(resolved.filter(([, o]) => outliers.includes(o) && o["kind"] === "m2"));
  let confidence: string;
  if (distinctSources.size >= 2 && support >= 2 * conflict) confidence = "high";
  else if (support > conflict) confidence = "medium";
  else confidence = "low";
  const oldMin = p["usd_m2_min"] ?? null;
  for (const o of obs) o["used"] = inGroup(o);
  p["usd_m2_min"] = pyRound(consensus);
  let sourceAmd: number | null = null;
  for (const [v, o] of group) {
    if (pyRound(v) === pyRound(consensus) && truthy(o["amd"]) && o["amd"] >= 20000) {
      sourceAmd = o["amd"];
      break;
    }
  }
  p["amd_m2_min"] = truthy(sourceAmd) ? pyRound(sourceAmd!) : pyRound((consensus * rate) / 1000) * 1000;
  if (!truthy(p["usd_m2_max"]) || p["usd_m2_max"] < p["usd_m2_min"] || (truthy(oldMin) && Math.abs(oldMin / consensus - 1) > AGREE)) {
    p["usd_m2_max"] = p["usd_m2_min"];
    p["amd_m2_max"] = p["amd_m2_min"];
  }
  p["price_confidence"] = confidence;
  p["price_flags"] = flags;
}
