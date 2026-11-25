/**
 * Helpers that reproduce Python behaviour the scrapers rely on, so ported code yields identical data:
 * `round()`, `json.dumps`, code-point string ordering, `urllib.parse.quote` and friends.
 */

/** Python's `round(x)` / `round(x, ndigits)`: ties to even, judged on the exact binary value. */
export function pyRound(x: number, ndigits = 0): number {
  if (!Number.isFinite(x)) return x;
  if (ndigits === 0) {
    const down = Math.floor(x);
    const diff = x - down;
    if (diff < 0.5) return down;
    if (diff > 0.5) return down + 1;
    return down % 2 === 0 ? down : down + 1;
  }
  if (ndigits > 0) {
    const exact = Math.abs(x).toFixed(Math.min(100, ndigits + 30));
    const cut = exact.indexOf(".") + 1 + ndigits;
    const kept = exact.slice(0, cut);
    const tie = /^50*$/.test(exact.slice(cut));
    const lastEven = Number(kept[kept.length - 1]) % 2 === 0;
    return tie && lastEven ? Number(x < 0 ? "-" + kept : kept) : Number(x.toFixed(Math.min(ndigits, 100)));
  }
  const scale = 10 ** -ndigits;
  return pyRound(x / scale) * scale;
}

/** Python float repr for a finite non-integer number (integers print without ".0": JSON parsing drops it anyway). */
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

function quoteString(s: string, ensureAscii: boolean): string {
  let out = JSON.stringify(s);
  if (ensureAscii) out = out.replace(/[\u007f-￿]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return out.replace(/[\u007f]/g, ensureAscii ? "\\u007f" : "\u007f");
}

export interface DumpOptions {
  /** Pretty-print with this many spaces per level (Python `indent=`); undefined = one line with ", " and ": ". */
  indent?: number;
  /** Python `ensure_ascii` (default true there). */
  ensureAscii?: boolean;
  sortKeys?: boolean;
  /** Python `separators=`; defaults to (", ", ": ") or (",", ": ") when indenting. */
  separators?: [string, string];
}

/** Compare strings by code point, as Python's `sorted()` does (JS compares UTF-16 code units). */
export function pyCompare(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

/**
 * `json.dumps(value, ...)` byte for byte. `Map` values are dumped as objects in insertion order, which
 * keeps integer-like keys in place (plain objects reorder them).
 */
export function pyDumps(value: unknown, options: DumpOptions = {}): string {
  const { indent, ensureAscii = true, sortKeys = false } = options;
  const [item, key] = options.separators ?? (indent === undefined ? [", ", ": "] : [",", ": "]);
  const dump = (v: unknown, level: number): string => {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return Number.isNaN(v) ? "NaN" : v > 0 ? "Infinity" : "-Infinity";
      return floatRepr(v);
    }
    if (typeof v === "string") return quoteString(v, ensureAscii);
    const pad = indent === undefined ? "" : "\n" + " ".repeat(indent * (level + 1));
    const end = indent === undefined ? "" : "\n" + " ".repeat(indent * level);
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      return "[" + pad + v.map((x) => dump(x, level + 1)).join(item + pad) + end + "]";
    }
    let entries: [string, unknown][] = v instanceof Map ? [...v.entries()].map(([k, x]) => [String(k), x]) : Object.entries(v as object);
    entries = entries.filter(([, x]) => x !== undefined);
    if (sortKeys) entries.sort((a, b) => pyCompare(a[0], b[0]));
    if (!entries.length) return "{}";
    return "{" + pad + entries.map(([k, x]) => quoteString(k, ensureAscii) + key + dump(x, level + 1)).join(item + pad) + end + "}";
  };
  return dump(value, 0);
}

const UNRESERVED = /^[A-Za-z0-9_.\-~]$/;

/** `urllib.parse.quote(s, safe)`: percent-encodes UTF-8 bytes except letters, digits, `_.-~` and `safe`. */
export function quote(s: string, safe = "/"): string {
  let out = "";
  for (const ch of s) {
    if (UNRESERVED.test(ch) || safe.includes(ch)) out += ch;
    else out += [...new TextEncoder().encode(ch)].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("");
  }
  return out;
}

/** `urllib.parse.quote_plus(s)`: like `quote` with no safe characters except space becoming "+". */
export function quotePlus(s: string, safe = ""): string {
  return quote(s, safe + " ").replaceAll(" ", "+");
}

/** `str.title()` for ASCII-and-Unicode letters: first letter of each cased run upper, the rest lower. */
export function title(s: string): string {
  return s.replace(/\p{L}[\p{L}\p{M}]*/gu, (w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase());
}

/** `collections.Counter(values)`: counts in first-seen order. */
export function counter<T>(values: Iterable<T>): Map<T, number> {
  const out = new Map<T, number>();
  for (const v of values) out.set(v, (out.get(v) ?? 0) + 1);
  return out;
}

/** `Counter.most_common()`: by count descending, ties in first-seen order (stable). */
export function mostCommon<T>(c: Map<T, number>, n?: number): [T, number][] {
  const out = [...c.entries()].sort((a, b) => b[1] - a[1]);
  return n === undefined ? out : out.slice(0, n);
}

/** Python `statistics.median`. */
export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (!n) throw new RangeError("no median for empty data");
  return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}

/** A `date.today()` source tests and parity runs can freeze (ES module exports can't be stubbed). */
export const clock = { now: () => new Date() };

/** Local calendar day as `YYYY-MM-DD`, like `date.today().isoformat()`. */
export function today(): string {
  const d = clock.now();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
