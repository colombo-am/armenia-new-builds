import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as F from "../fetch.ts";

test("non-ASCII path characters are percent-encoded, URL punctuation kept", () => {
  assert.equal(F.quoteUrl("https://www.narim.am/am/բ.html?a=1&b=%20"), "https://www.narim.am/am/%D5%A2.html?a=1&b=%20");
});

test("writeJson writes atomically with a trailing newline", () => {
  const path = join(mkdtempSync(join(tmpdir(), "ps-")), "a", "b.json");
  F.writeJson(path, { a: "Կ" }, 1);
  assert.equal(readFileSync(path, "utf8"), '{\n "a": "Կ"\n}\n');
});
