import assert from "node:assert/strict";
import { test } from "node:test";
import * as C from "../check_urls.ts";

test("classify maps a status to a verdict", () => {
  const verdicts = [null, 200, 301, 399, 400, 403, 404, 410, 429, 500, 199].map((s) => C.classify(s, null));
  assert.deepEqual(verdicts, ["unreachable", "ok", "ok", "ok", "error", "blocked", "missing", "missing", "blocked", "error", "error"]);
});

test("squash and tokens keep Latin, Armenian and Cyrillic letters and digits only", () => {
  assert.equal(C.squash("Nor-Avan, ԱՐԱՄ!"), "noravanարամ");
  assert.equal(C.squash(null), "");
  assert.deepEqual(C.tokens("Nor Avan Residential Complex 12"), ["nor", "avan"]);
  assert.deepEqual(C.tokens("Նոր Ավան բնակելի համալիր"), ["նոր", "ավան"]);
});

test("signals list name, address and developer words", () => {
  assert.deepEqual(C.signals({ title: "Nor Avan Residential", address: "Komitas 12/3, Yerevan", developer: "Acme Group" }),
    [["title", ["nor", "avan"]], ["address", ["komitas", "12"]], ["developer", ["acme", "group"]]]);
  assert.deepEqual(C.signals({ developer: "Unknown developer", address: "12" }), []);
});

test("encoded percent-encodes IRIs and punycodes hosts", () => {
  assert.equal(C.encoded("https://a.am/ü/é?ü=é#f"), "https://a.am/%C3%BC/%C3%A9?%C3%BC=%C3%A9");
  assert.equal(C.encoded("http://пример.рф/путь"), "http://xn--e1afmkfd.xn--p1ai/%D0%BF%D1%83%D1%82%D1%8C");
  assert.equal(C.encoded("https://a.am"), "https://a.am");
  assert.equal(C.encoded("https://a.am/a%20b c?x=1%2B+2"), "https://a.am/a%20b%20c?x=1%2B+2");
});

test("body_text keeps visible text and script payloads, drops styles and decodes entities", () => {
  assert.equal(C.bodyText("<p>a&amp;b&nbsp;&#169; &lt;</p><style>p{}</style><script type='x'>&amp;</script>").replace(/\s+/g, " ").trim(), "a&b \u00a9 < &");
  assert.equal(C.bodyText("<SCRIPT>var a=1</SCRIPT>x").includes("var a=1"), true);
});

const project = { id: "p1", title: "Nor Avan Complex", address: "Komitas 12, Yerevan", developer: "Acme Group" };

test("content_verdict: a page naming the project matches, an unrelated one mismatches", () => {
  const filler = "lorem ipsum ".repeat(30);
  const match = C.contentVerdict(`<h1>Nor Avan Residential Complex</h1>${filler}`, [project]);
  assert.deepEqual(match, { content: "match", matched: "p1", matched_on: "title", evidence: "2/2 words of title" });
  const none = C.contentVerdict(`<p>${"nothing here at all ".repeat(20)}</p>`, [project, { id: "p2" }, { id: "p3" }, { id: "p4" }]);
  assert.deepEqual(none, { content: "mismatch", checked_projects: ["p1", "p2", "p3"] });
});

test("content_verdict: one of three words is weak; street and house number match; short pages are empty", () => {
  const filler = "lorem ipsum ".repeat(30);
  const weak = C.contentVerdict(`<p>Komitas ${filler}</p>`, [{ id: "w", title: "Komitas Avenue Plaza", address: "" }]);
  assert.equal(weak["content"], "weak");
  assert.equal(weak["evidence"], "1/3 words of title");
  const address = C.contentVerdict(`<p>Komitas 12 ${filler}</p>`, [{ id: "a", address: "Komitas 12, Yerevan" }]);
  assert.deepEqual(address, { content: "match", matched: "a", matched_on: "address", evidence: "2/2 words of address" });
  assert.deepEqual(C.contentVerdict("<p>short</p>", [project]), { content: "empty" });
});

test("content_verdict reads the url as part of the page", () => {
  const filler = "x ".repeat(120);
  assert.equal(C.contentVerdict(`<p>${filler}</p>`, [project], "https://a.am/nor-avan-complex")["content"], "match");
});

test("fetch reports status, redirects, errors and DNS failures (local server)", async (t) => {
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    if (req.url === "/ok") res.writeHead(200, { "Content-Type": "text/html" }).end("x".repeat(10_000));
    else if (req.url === "/go") res.writeHead(302, { Location: "/ok" }).end();
    else res.writeHead(404, "Not Found").end("gone");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const ok = await C.fetch(`${base}/ok`);
  assert.equal(ok.status, 200);
  assert.equal(ok.bytes, 4096);
  assert.equal(ok.ctype, "text/html");
  assert.equal(ok.final_url, `${base}/ok`);
  const redirected = await C.fetch(`${base}/go`, null, 100);
  assert.equal(redirected.final_url, `${base}/ok`);
  assert.equal(redirected.bytes, 100);
  const missing = await C.fetch(`${base}/nope`);
  assert.deepEqual([missing.status, missing.error, missing.final_url], [404, "Not Found", `${base}/nope`]);
  const dead = await C.fetch("http://nonexistent-host.invalid/");
  assert.equal(dead.status, null);
  assert.equal(dead.dns, true);
  assert.match(dead.error!, /^TypeError: /);
});
