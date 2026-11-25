import assert from "node:assert/strict";
import { test } from "node:test";
import * as R from "../register_owners.ts";

test("spelling variants of Է/Ե and Օ/Ո are one letter", () => {
  assert.equal(R.translateSpelling("Էդվարդ օ"), "Եդվարդ ո");
  assert.deepEqual(R.nameTokens("Արամյան, Էդ-Արամ"), ["ԱՐԱՄ", "ԱՐԱՄՅԱՆ", "ԵԴ"]);
  assert.deepEqual(R.nameTokens(null), []);
});

test("same_person ignores order and tolerates one slip per word", () => {
  assert.equal(R.samePerson("Արամ Արամյան", "Արամյան Արամ"), true);
  assert.equal(R.samePerson("Մարությյան Արամ", "Մարությունյան Արամ"), true);
  assert.equal(R.samePerson("Արմեն Սարգսյան", "Արման Սարգսյան"), false);
  assert.equal(R.samePerson("Արամ", "Արամ"), false);
  assert.equal(R.samePerson(null, "Արամ Արամյան"), false);
});

const record = {
  declarations: [
    { url: "u1", approved: "01/03/2020", owners: [{ first: "Արամ", last: "Արամյան", share: 50 }, { first: "Բաբկեն", last: "Բաբկենյան", share: 50 }] },
    { url: "u2", approved: "15/06/2024", owners: [{ first: "Արամ", last: "Արամյան", share: 100 }] },
    { url: "u3", approved: "bad", owners: [{ first: "X", last: "Y" }] },
    { url: "u4", approved: "01/01/2025", owners: [] },
  ],
};

test("owner_history lists current owners first, then former owners with the declaration that dropped them", () => {
  const history = R.ownerHistory(record);
  assert.deepEqual(history, [
    { name: "Արամ Արամյան", share: 100, current: true, declaration: "u2", declared: "2024-06-15", until: null },
    { name: "Բաբկեն Բաբկենյան", share: 50, current: false, declaration: "u1", declared: "2020-03-01", until: "2024-06-15" },
  ]);
  assert.equal(R.findOwner("Արամյան Արամ", history), history[0]);
  assert.equal(R.findOwner("Ոչ Ոք", history), null);
});

test("owner_history is empty without readable declarations", () => {
  assert.deepEqual(R.ownerHistory(null), []);
  assert.deepEqual(R.ownerHistory({}), []);
});

test("a null name part is written the way Python's f-string writes it", () => {
  const h = R.ownerHistory({ declarations: [{ url: "u", approved: "01/01/2020", owners: [{ first: null, last: "Z" }] }] });
  assert.equal(h[0]!.name, "None Z");
});
