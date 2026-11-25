import { test } from "node:test";
import assert from "node:assert/strict";

Object.assign(globalThis, { location: { search: "" }, localStorage: { getItem: () => null } });
const { esc, safeUrl, money, compactMoney, state, colorFor, debounce, quarter } = await import("./util.ts");

test("esc escapes HTML metacharacters and tolerates null", () => {
  assert.equal(esc(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc(0), "0");
});

test("safeUrl allows only http(s), mailto and tel", () => {
  assert.equal(safeUrl("https://a.am/x"), "https://a.am/x");
  assert.equal(safeUrl("  HTTP://a.am "), "HTTP://a.am");
  assert.equal(safeUrl("mailto:a@b.c"), "mailto:a@b.c");
  assert.equal(safeUrl("javascript:alert(1)"), "#");
  assert.equal(safeUrl(42), "#");
});

test("money and compactMoney follow the selected currency", () => {
  state.currency = "USD";
  assert.equal(money(1250, 480000, "/m²"), "$1,250/m²");
  assert.equal(money(null, 1), "-");
  assert.equal(compactMoney(1_500_000, null), "$1.5M");
  assert.equal(compactMoney(25_000_000, null), "$25M");
  assert.equal(compactMoney(45_400, null), "$45k");
  assert.equal(compactMoney(999, null), "$999");
  state.currency = "AMD";
  assert.equal(money(1, 480000), "֏480,000");
  assert.equal(compactMoney(null, 2000), "֏2k");
  state.currency = "USD";
});

test("colorFor is deterministic hsl", () => {
  assert.equal(colorFor(0), "hsl(12.0, 78%, 48%)");
  assert.equal(colorFor(0), colorFor(0));
  assert.notEqual(colorFor(1), colorFor(2));
});

test("quarter handles missing and invalid dates", () => {
  assert.equal(quarter(null), "-");
  assert.equal(quarter("nope"), "-");
});

test("debounce collapses calls into the last one", async () => {
  const seen: number[] = [];
  const f = debounce((n: number) => seen.push(n), 10);
  f(1); f(2); f(3);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(seen, [3]);
});
