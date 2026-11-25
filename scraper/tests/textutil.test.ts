import assert from "node:assert/strict";
import { test } from "node:test";
import { SequenceMatcher, htmlText, isoDay, pyStrip, truthy } from "../textutil.ts";

test("html_text drops tags, decodes entities and collapses whitespace", () => {
  assert.equal(htmlText("<p>A&nbsp;B &amp; C &lt;x&gt;</p>"), "A B & C <x>");
  assert.equal(htmlText("<b>x</b><i>y</i>"), "x y");
  assert.equal(htmlText(null), "");
  assert.equal(htmlText("&euro;&#8364;&#x20AC;"), "€€€");
  assert.equal(htmlText("  a \t\n  b c\x1c d\x85 e "), "a b c d e");
});

test("python whitespace differs from JS at U+FEFF and the C0 separators", () => {
  assert.equal(pyStrip("﻿ x \x1c"), "﻿ x");
  assert.equal(htmlText("a﻿b"), "a﻿b");
});

test("iso_day reads day-first dates in any of the register separators", () => {
  assert.equal(isoDay("19/02/2026"), "2026-02-19");
  assert.equal(isoDay("09-07-2015"), "2015-07-09");
  assert.equal(isoDay("07.10.2025"), "2025-10-07");
  assert.equal(isoDay("approved 1/1/2020"), null);
  assert.equal(isoDay(null), null);
  assert.equal(isoDay(""), null);
});

test("truthy follows Python", () => {
  for (const v of [null, undefined, false, 0, "", [], {}, NaN]) assert.equal(truthy(v), false);
  for (const v of [true, 1, -1, "0", [0], { a: 1 }]) assert.equal(truthy(v), true);
});

test("SequenceMatcher matches CPython difflib", () => {
  const ratio = (a: string, b: string) => new SequenceMatcher(null, a, b).ratio();
  assert.equal(ratio("abcd", "bcde"), 0.75);
  assert.equal(ratio("Արմեն", "Արման"), 0.8);
  assert.equal(ratio("Մարությյան", "Մարությունյան"), 0.8695652173913043);
  assert.equal(ratio("", ""), 1.0);
  assert.equal(ratio("😀ab", "ab😀"), 4 / 6);
  assert.deepEqual(new SequenceMatcher(null, "abcd", "bcde").getMatchingBlocks(), [{ a: 1, b: 0, size: 3 }, { a: 4, b: 4, size: 0 }]);
});

test("SequenceMatcher treats frequent elements of long sequences as junk (autojunk)", () => {
  assert.equal(ratio300("a".repeat(300) + "xyz", "xyz" + "a".repeat(300)), 0.009900990099009901);
  assert.equal(new SequenceMatcher(null, "ab".repeat(150), "ab".repeat(100) + "c".repeat(100)).ratio(), 0.6666666666666666);
  assert.deepEqual(new SequenceMatcher(null, "ab".repeat(150), "ab".repeat(100) + "c".repeat(100)).getMatchingBlocks(),
    [{ a: 0, b: 0, size: 200 }, { a: 300, b: 300, size: 0 }]);
});

function ratio300(a: string, b: string): number {
  return new SequenceMatcher(null, a, b).ratio();
}
