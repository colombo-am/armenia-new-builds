/** Small text helpers shared by the scrapers that read Armenian registers and bulletins. */
import { decodeHTML } from "entities";

/** Characters Python's `\s` and `str.strip()` treat as whitespace (differs from JS at U+FEFF and U+001C-U+001F, U+0085). */
export const PY_SPACE = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const SPACE_RUN = new RegExp(`[${PY_SPACE}]+`, "gu");
const SPACE_EDGES = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "gu");

/** Python `str.strip()`. */
export function pyStrip(s: string): string {
  return s.replace(SPACE_EDGES, "");
}

/** Python truthiness of a JSON value: not null/undefined/false/0/""/[]/{}. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (typeof v === "number") return !Number.isNaN(v);
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map || v instanceof Set) return v.size > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/** Visible text of an HTML fragment: tags dropped, entities decoded, whitespace collapsed. */
export function htmlText(fragment: string | null | undefined): string {
  return pyStrip(decodeHTML((fragment || "").replace(/<[^>]+>/g, " ")).replace(SPACE_RUN, " "));
}

/** A day-first date as the registers print it (19/02/2026, 09-07-2015, 07.10.2025) → 2026-02-19. */
export function isoDay(value: string | null | undefined): string | null {
  const m = /(\p{Nd}{2})[./-](\p{Nd}{2})[./-](\p{Nd}{4})/u.exec(value || "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** A run of `size` equal elements starting at `a[a]` and `b[b]`. */
export interface Match {
  a: number;
  b: number;
  size: number;
}

/**
 * Python `difflib.SequenceMatcher`: a port of the same algorithm (including `isjunk` and the
 * `autojunk` heuristic for sequences of 200+ elements), so `ratio()` matches CPython exactly.
 * Strings are compared by code point, like Python.
 */
export class SequenceMatcher<T = string> {
  isjunk: ((x: T) => boolean) | null;
  autojunk: boolean;
  a: T[] = [];
  b: T[] = [];
  private b2j = new Map<T, number[]>();
  private bjunk = new Set<T>();
  private blocks: Match[] | null = null;

  constructor(isjunk: ((x: T) => boolean) | null = null, a: string | T[] = "", b: string | T[] = "", autojunk = true) {
    this.isjunk = isjunk;
    this.autojunk = autojunk;
    this.setSeqs(a, b);
  }

  setSeqs(a: string | T[], b: string | T[]): void {
    this.a = typeof a === "string" ? (Array.from(a) as T[]) : a;
    this.setSeq2(b);
    this.blocks = null;
  }

  setSeq2(b: string | T[]): void {
    this.b = typeof b === "string" ? (Array.from(b) as T[]) : b;
    this.blocks = null;
    this.chainB();
  }

  private chainB(): void {
    const b2j = new Map<T, number[]>();
    this.b.forEach((elt, i) => {
      const idx = b2j.get(elt);
      if (idx) idx.push(i);
      else b2j.set(elt, [i]);
    });
    const junk = new Set<T>();
    if (this.isjunk) {
      for (const elt of b2j.keys()) if (this.isjunk(elt)) junk.add(elt);
      for (const elt of junk) b2j.delete(elt);
    }
    const n = this.b.length;
    if (this.autojunk && n >= 200) {
      const ntest = Math.floor(n / 100) + 1;
      const popular = [...b2j].filter(([, idx]) => idx.length > ntest).map(([elt]) => elt);
      for (const elt of popular) b2j.delete(elt);
    }
    this.b2j = b2j;
    this.bjunk = junk;
  }

  findLongestMatch(alo = 0, ahi: number = this.a.length, blo = 0, bhi: number = this.b.length): Match {
    const { a, b, b2j, bjunk } = this;
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (const j of b2j.get(a[i]!) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) [besti, bestj, bestsize] = [i - k + 1, j - k + 1, k];
      }
      j2len = next;
    }
    while (besti > alo && bestj > blo && !bjunk.has(b[bestj - 1]!) && a[besti - 1] === b[bestj - 1]) [besti, bestj, bestsize] = [besti - 1, bestj - 1, bestsize + 1];
    while (besti + bestsize < ahi && bestj + bestsize < bhi && !bjunk.has(b[bestj + bestsize]!) && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    while (besti > alo && bestj > blo && bjunk.has(b[bestj - 1]!) && a[besti - 1] === b[bestj - 1]) [besti, bestj, bestsize] = [besti - 1, bestj - 1, bestsize + 1];
    while (besti + bestsize < ahi && bestj + bestsize < bhi && bjunk.has(b[bestj + bestsize]!) && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return { a: besti, b: bestj, size: bestsize };
  }

  /** Maximal non-overlapping matching runs in order, ending with the `(len(a), len(b), 0)` sentinel. */
  getMatchingBlocks(): Match[] {
    if (this.blocks) return this.blocks;
    const la = this.a.length;
    const lb = this.b.length;
    const queue: [number, number, number, number][] = [[0, la, 0, lb]];
    const found: Match[] = [];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop()!;
      const x = this.findLongestMatch(alo, ahi, blo, bhi);
      if (x.size) {
        found.push(x);
        if (alo < x.a && blo < x.b) queue.push([alo, x.a, blo, x.b]);
        if (x.a + x.size < ahi && x.b + x.size < bhi) queue.push([x.a + x.size, ahi, x.b + x.size, bhi]);
      }
    }
    found.sort((p, q) => p.a - q.a || p.b - q.b || p.size - q.size);
    const out: Match[] = [];
    let cur: Match = { a: 0, b: 0, size: 0 };
    for (const m of found) {
      if (cur.a + cur.size === m.a && cur.b + cur.size === m.b) cur.size += m.size;
      else {
        if (cur.size) out.push(cur);
        cur = { ...m };
      }
    }
    if (cur.size) out.push(cur);
    out.push({ a: la, b: lb, size: 0 });
    this.blocks = out;
    return out;
  }

  /** Similarity in [0, 1]: `2 * matches / (len(a) + len(b))`, 1.0 for two empty sequences. */
  ratio(): number {
    const matches = this.getMatchingBlocks().reduce((n, m) => n + m.size, 0);
    const length = this.a.length + this.b.length;
    return length ? (2.0 * matches) / length : 1.0;
  }
}
