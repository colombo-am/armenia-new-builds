import assert from "node:assert/strict";
import { test } from "node:test";
import { counter, median, mostCommon, pyCompare, pyDumps, pyRound, quote, quotePlus, title } from "../pycompat.ts";

test("pyRound rounds ties to even and judges on the binary value", () => {
  assert.deepEqual([0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 2.6, 2.4].map((x) => pyRound(x)), [0, 2, 2, 0, -2, -2, 3, 2]);
  assert.equal(pyRound(2.675, 2), 2.67);
  assert.equal(pyRound(0.125, 2), 0.12);
  assert.equal(pyRound(0.375, 2), 0.38);
  assert.equal(pyRound(1.005, 2), 1);
  assert.equal(pyRound(-0.125, 2), -0.12);
  assert.equal(pyRound(1250, -2), 1200);
  assert.equal(pyRound(360.549336, 2), 360.55);
});

test("pyDumps matches json.dumps formatting", () => {
  const v = { b: [1, 2.5, "Կé"], a: null, c: true, d: {}, e: [] };
  assert.equal(pyDumps(v), '{"b": [1, 2.5, "\\u053f\\u00e9"], "a": null, "c": true, "d": {}, "e": []}');
  assert.equal(pyDumps(v, { ensureAscii: false, indent: 1, sortKeys: true }), '{\n "a": null,\n "b": [\n  1,\n  2.5,\n  "Կé"\n ],\n "c": true,\n "d": {},\n "e": []\n}');
  assert.equal(pyDumps({ x: 1, y: [1] }, { separators: [",", ":"] }), '{"x":1,"y":[1]}');
  assert.equal(pyDumps(new Map([["2", 1], ["1", 2]])), '{"2": 1, "1": 2}');
  assert.equal(pyDumps([1e-7, 1e22, 0.00001, 123456789012345680000, 0.1 + 0.2]), "[1e-07, 1e+22, 1e-05, 1.2345678901234568e+20, 0.30000000000000004]");
  assert.equal(pyDumps('"\n\t\\'), '"\\"\\n\\t\\\\"');
});

test("pyCompare orders by code point, not UTF-16 unit", () => {
  assert.ok(pyCompare("￿", "\u{10000}") < 0);
  assert.ok("￿" > "\u{10000}");
  assert.deepEqual(["b", "a", "ա"].sort(pyCompare), ["a", "b", "ա"]);
});

test("quote and quote_plus follow urllib", () => {
  assert.equal(quote("a b/ա?"), "a%20b/%D5%A1%3F");
  assert.equal(quote("a b/c", ""), "a%20b%2Fc");
  assert.equal(quotePlus("a b&ա"), "a+b%26%D5%A1");
});

test("title, counter and median", () => {
  assert.equal(title("hello wORLD o'neil"), "Hello World O'Neil");
  assert.deepEqual(mostCommon(counter(["a", "b", "b", "c", "c"])), [["b", 2], ["c", 2], ["a", 1]]);
  assert.equal(median([3, 1, 2, 10]), 2.5);
});
