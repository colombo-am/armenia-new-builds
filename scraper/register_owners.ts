/**
 * Owners of a company as its beneficial-owner declarations in the state register show them.
 *
 * scraper/eregister.py stores every declaration a company filed, each naming its owners. This module
 * turns that into who owns the company now (named in the latest readable declaration) and who owned it
 * before (named only in older ones), each with the declaration that says so, the evidence an
 * ownership link in the connections graph points to.
 */
import { pyCompare } from "./pycompat.ts";
import { SequenceMatcher, isoDay, pyStrip, truthy } from "./textutil.ts";

/** Է/Ե and Օ/Ո are written both ways in the register; case and punctuation do not matter */
export const SPELLING: Record<string, string> = { "Է": "Ե", "Օ": "Ո", "է": "ե", "օ": "ո" };

/** `str.translate(SPELLING)`. */
export function translateSpelling(s: string): string {
  let out = "";
  for (const ch of s) out += Object.hasOwn(SPELLING, ch) ? SPELLING[ch] : ch;
  return out;
}

const tokenCache = new Map<string, string[]>();

export function nameTokens(name: string | null | undefined): string[] {
  const key = name ?? "";
  let tokens = tokenCache.get(key);
  if (!tokens) {
    tokens = (translateSpelling(key).toUpperCase().match(/[\p{L}\p{N}_]+/gu) ?? []).sort(pyCompare);
    tokenCache.set(key, tokens);
  }
  return tokens;
}

/**
 * Two spellings of one name. The register mistypes letters («Ամատւնի», «Մարությյան») and some
 * records put the surname first, so words are compared in any order, each allowed one slip.
 */
export function samePerson(a: string | null | undefined, b: string | null | undefined): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.length < 2 || tb.length < 2) return false;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const pool = [...long];
  for (const word of short) {
    const at = pool.indexOf(word);
    if (at >= 0) { // the usual case: the same spelling
      pool.splice(at, 1);
      continue;
    }
    let score = -1;
    let best = "";
    for (const w of pool) {
      const r = new SequenceMatcher(null, word, w).ratio();
      if (r > score || (r === score && pyCompare(w, best) > 0)) [score, best] = [r, w];
    }
    if (score < 0.85) return false; // Արմեն/Արման (0.80) are two names
    pool.splice(pool.indexOf(best), 1);
  }
  return true;
}

export interface Owner {
  name: string;
  share: unknown;
  current: boolean;
  declaration: string;
  declared: string | null;
  until: string | null;
}

type Record_ = Record<string, any>;

/** `str(o.get(key, ""))`: a missing key is "", a null value is "None". */
const pyGet = (o: Record_, key: string): string => (!Object.hasOwn(o, key) ? "" : o[key] === null ? "None" : String(o[key]));

/**
 * Everyone the company's declarations name, newest declaration first.
 *
 * Each owner: {name, share, current, declaration (url of the newest declaration naming them),
 * declared (its date), until (for a former owner: date of the first declaration that no longer
 * names them)}. Empty when the register has no readable declaration for the company.
 */
export function ownerHistory(record: Record_ | null | undefined): Owner[] {
  const all: Record_[] = truthy(record?.["declarations"]) ? record!["declarations"] : [];
  const decls = all.filter((d) => truthy(d["owners"]) && isoDay(d["approved"]));
  // newest first; sort is stable like Python's, with reverse=True keeping equal dates in input order
  decls.sort((x, y) => pyCompare(isoDay(y["approved"])!, isoDay(x["approved"])!));
  const out: Owner[] = [];
  decls.forEach((d, i) => {
    for (const o of d["owners"] as Record_[]) {
      const name = pyStrip(`${pyGet(o, "first")} ${pyGet(o, "last")}`);
      if (out.some((x) => samePerson(name, x.name))) continue;
      out.push({ name, share: o["share"] ?? null, current: i === 0, declaration: d["url"], declared: isoDay(d["approved"]),
        until: i ? isoDay(decls[i - 1]!["approved"]) : null });
    }
  });
  return out;
}

export function findOwner(name: string | null | undefined, history: Owner[]): Owner | null {
  return history.find((o) => samePerson(name, o.name)) ?? null;
}
