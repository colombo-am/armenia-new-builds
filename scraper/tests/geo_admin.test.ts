import assert from "node:assert/strict";
import { test } from "node:test";
import * as G from "../geo_admin.ts";

type Pt = [number, number];
const square = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const way = (pts: Pt[], role = "outer") => ({ type: "way", role, geometry: pts.map(([lon, lat]) => ({ lon, lat })) });

test("locate: Yerevan districts, towns and provinces from the OSM boundaries", () => {
  assert.deepEqual(G.locate(40.1776, 44.5126), ["Yerevan", "Kentron"]);
  assert.deepEqual(G.locate(40.215, 44.58), ["Yerevan", "Avan"]);
  assert.deepEqual(G.locate(40.2731, 44.6258), ["Kotayk", "Abovyan"]);
  assert.deepEqual(G.locate(40.534, 44.716), ["Kotayk", "Tsaghkadzor"]);
  assert.deepEqual(G.locate(40.8128, 44.4883), ["Lori", "Vanadzor"]);
  assert.deepEqual(G.locate(39.2075, 46.4058), ["Syunik", "Kapan"]);
});

test("locate: outside a town polygon the fallback town, then '<province> (other)'", () => {
  assert.deepEqual(G.locate(40.7894, 43.8475), ["Shirak", "Shirak (other)"]);
  assert.deepEqual(G.locate(40.7894, 43.8475, "Shirak province, Gyumri city"), ["Shirak", "Gyumri"]);
  assert.deepEqual(G.locate(40.7894, 43.8475, "Yerevan"), ["Shirak", "Shirak (other)"]);
  assert.deepEqual(G.locate(41.9, 44.0), [null, "None (other)"]);
});

test("assembleRings joins open ways end to end in either direction and drops dangling chains", () => {
  const sq = square(0, 0, 2, 2);
  const rings = G.assembleRings([sq.slice(0, 3), sq.slice(2, 4), [sq[3]!, sq[4]!], [[5, 5], [6, 6]]]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0]!.length, 5);
  const reversed = G.assembleRings([sq.slice(2, 5), sq.slice(0, 3).reverse()]);
  assert.equal(reversed.length, 1);
  assert.deepEqual(G.assembleRings([[[0, 0], [1, 1]], [[1, 1], [2, 0]]]), []);
});

test("closed ways are rings of their own; rings need at least four points", () => {
  assert.equal(G.assembleRings([square(0, 0, 1, 1), square(5, 5, 6, 6)]).length, 2);
  assert.deepEqual(G.assembleRings([[[0, 0], [1, 1], [0, 0]]]), []);
});

test("multipolygon: outer rings minus inner rings, boundary excluded", () => {
  const area = G._relationPolygon({ members: [way(square(0, 0, 10, 10).slice(0, 3)), way(square(0, 0, 10, 10).slice(2)), way(square(4, 4, 6, 6), "inner"), way(square(20, 0, 22, 2))] })!;
  assert.ok(G.areaContains(area, 1, 1));
  assert.ok(G.areaContains(area, 21, 1));
  assert.ok(!G.areaContains(area, 5, 5), "inside the hole");
  assert.ok(!G.areaContains(area, 4, 5), "on the hole's edge");
  assert.ok(!G.areaContains(area, 0, 5), "on the outer edge");
  assert.ok(!G.areaContains(area, 10, 10), "on a vertex");
  assert.ok(!G.areaContains(area, 15, 5), "between the two outer rings");
  assert.ok(!G.areaContains(area, -1, 5));
});

test("a relation without a closed outer ring has no polygon", () => {
  assert.equal(G._relationPolygon({ members: [way([[0, 0], [1, 0]])] }), null);
  assert.equal(G._relationPolygon({ members: [{ type: "node" }] }), null);
  assert.equal(G._relationPolygon({}), null);
});

test("province_hint names a province only when exactly one is mentioned", () => {
  assert.equal(G.provinceHint("Lori region, Vanadzor"), "Lori");
  assert.equal(G.provinceHint("Լոռի մարզ"), "Lori");
  assert.equal(G.provinceHint("ЛОРИ"), "Lori");
  assert.equal(G.provinceHint("Armavir, Kotayk"), null);
  assert.equal(G.provinceHint("Yerevan"), null);
  assert.equal(G.provinceHint("Ararat province"), "Ararat");
  assert.equal(G.provinceHint("Ararat st"), null);
  assert.equal(G.provinceHint(null), null);
});

test("province_hint: \\blori\\b is a Unicode word boundary", () => {
  assert.equal(G.provinceHint("Lorinsk"), null);
  assert.equal(G.provinceHint("Pellori"), null);
  assert.equal(G.provinceHint("lori5"), null);
  assert.equal(G.provinceHint("loriԱ"), null);
  assert.equal(G.provinceHint("(Lori)"), "Lori");
});

test("mentioned_place: towns, Yerevan districts and ambiguity", () => {
  assert.deepEqual(G.mentionedPlace("Avan, Yerevan"), ["Yerevan", "Avan"]);
  assert.deepEqual(G.mentionedPlace("Ավան"), ["Yerevan", "Avan"]);
  assert.deepEqual(G.mentionedPlace("Davtashen 3rd block"), ["Yerevan", "Davtashen"]);
  assert.deepEqual(G.mentionedPlace("Abovyan city"), [null, "Abovyan"]);
  assert.deepEqual(G.mentionedPlace("Abovyan st 5, Yerevan"), [null, null]);
  assert.deepEqual(G.mentionedPlace("Abovyan Street"), [null, null]);
  assert.deepEqual(G.mentionedPlace("Masis, Armasis"), [null, "Masis"]);
  assert.deepEqual(G.mentionedPlace("Arabkir, Avan"), [null, null]);
  assert.deepEqual(G.mentionedPlace("Arinj, Avan"), [null, "Arinj"]);
  assert.deepEqual(G.mentionedPlace(null), [null, null]);
});

test("mentioned_place: Avan needs word boundaries, also next to Armenian and Cyrillic letters", () => {
  assert.deepEqual(G.mentionedPlace("avanist"), [null, null]);
  assert.deepEqual(G.mentionedPlace("Avanes"), [null, null]);
  assert.deepEqual(G.mentionedPlace("Nor Avan"), ["Yerevan", "Avan"]);
  assert.deepEqual(G.mentionedPlace("Նոր Նորք"), ["Yerevan", "Nor Nork"]);
  assert.deepEqual(G.mentionedPlace("нор-норк"), ["Yerevan", "Nor Nork"]);
  assert.deepEqual(G.mentionedPlace("Nork-Marash"), ["Yerevan", "Nork-Marash"]);
  assert.deepEqual(G.mentionedPlace("Masisի"), [null, null]);
});

test("normalize_town: canonical names, province words and Yerevan districts removed", () => {
  assert.equal(G.normalizeTown("Kotayk province, Abovyan city"), "Abovyan");
  assert.equal(G.normalizeTown("Echmiadzin"), "Vagharshapat (Etchmiadzin)");
  assert.equal(G.normalizeTown("Tsakhkadzor (resort)"), "Tsaghkadzor");
  assert.equal(G.normalizeTown("Dzorakhbyur"), "Dzoraghbyur");
  assert.equal(G.normalizeTown("Armavir Province"), null);
  assert.equal(G.normalizeTown("Yerevan, Avan"), null);
  assert.equal(G.normalizeTown("Arinj village"), "Arinj");
  assert.equal(G.normalizeTown("Գյումրի քաղաք"), "Գյումրի");
  assert.equal(G.normalizeTown("gyumri"), "Gyumri");
  assert.equal(G.normalizeTown("Town"), null);
  assert.equal(G.normalizeTown(""), null);
  assert.equal(G.normalizeTown(null), null);
});

test("normalize_town: the removed words are whole words only", () => {
  assert.equal(G.normalizeTown("Cityville"), "Cityville");
  assert.equal(G.normalizeTown("Marzuk"), "Marzuk");
  assert.equal(G.normalizeTown("Ծաղկաձոր քաղաք"), "Ծաղկաձոր");
});

test("pyStrip strips what Python's str.strip strips", () => {
  assert.equal(G.pyStrip("\u001c a\u0085 "), "a");
  assert.equal(G.pyStrip("﻿a"), "﻿a");
});
