import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { CONTENT_TYPES, handler, resolveInside } from "../../serve.ts";

let base: string;
let server: Server;
let root: string;

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-"));
  root = join(dir, "web");
  mkdirSync(join(root, "js"), { recursive: true });
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "empty"));
  mkdirSync(join(root, "sub"));
  writeFileSync(join(dir, "secret.txt"), "top secret");
  writeFileSync(join(root, "index.html"), "<h1>home</h1>");
  writeFileSync(join(root, "sub", "index.html"), "<h1>sub</h1>");
  writeFileSync(join(root, "js", "app.js"), "export {};");
  writeFileSync(join(root, "js", "app.mjs"), "export {};");
  writeFileSync(join(root, "js", "app.js.map"), "{}");
  writeFileSync(join(root, "styles.css"), "a{}");
  writeFileSync(join(root, "data", "projects.json"), '{"a":"é"}');
  writeFileSync(join(root, "data", "db.sqlite"), "SQLite format 3\0");
  writeFileSync(join(root, "logo.svg"), "<svg/>");
  writeFileSync(join(root, "p.png"), "png");
  writeFileSync(join(root, "p.jpg"), "jpg");
  writeFileSync(join(root, "p.webp"), "webp");
  writeFileSync(join(root, "f.woff2"), "font");
  writeFileSync(join(root, "unknown.xyz"), "?");
  writeFileSync(join(root, "space name.txt"), "spaced");
  symlinkSync(join(dir, "secret.txt"), join(root, "link.txt"));
  server = createServer(handler(root));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  server.closeAllConnections();
});

const get = (path: string, init?: RequestInit) => fetch(base + path, { redirect: "manual", ...init });

test("serves files with their content types", async () => {
  const expected: Record<string, string> = {
    "/js/app.js": "text/javascript; charset=utf-8", "/js/app.mjs": "text/javascript; charset=utf-8",
    "/styles.css": "text/css; charset=utf-8", "/data/projects.json": "application/json; charset=utf-8",
    "/index.html": "text/html; charset=utf-8", "/logo.svg": "image/svg+xml", "/p.png": "image/png", "/p.jpg": "image/jpeg",
    "/p.webp": "image/webp", "/f.woff2": "font/woff2", "/js/app.js.map": "application/json; charset=utf-8",
    "/data/db.sqlite": "application/vnd.sqlite3", "/unknown.xyz": "application/octet-stream",
  };
  for (const [path, type] of Object.entries(expected)) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("content-type"), type, path);
    await res.arrayBuffer();
  }
  assert.equal(CONTENT_TYPES[".js"], expected["/js/app.js"]);
});

test("serves UTF-8 bodies and percent-encoded names", async () => {
  assert.equal(await (await get("/data/projects.json")).text(), '{"a":"é"}');
  assert.equal(await (await get("/space%20name.txt")).text(), "spaced");
});

test("serves index.html for a directory and redirects when the slash is missing", async () => {
  assert.equal(await (await get("/")).text(), "<h1>home</h1>");
  assert.equal(await (await get("/sub/")).text(), "<h1>sub</h1>");
  const res = await get("/sub?x=1");
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "/sub/?x=1");
  assert.equal((await get("/empty/")).status, 404);
});

test("sends no-cache headers so a rebuild shows up", async () => {
  const res = await get("/index.html");
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  assert.match(res.headers.get("cache-control") ?? "", /no-cache/);
  assert.equal(res.headers.get("content-length"), "13");
  assert.equal((await get("/nope.html")).headers.get("cache-control")?.includes("no-store"), true);
});

test("answers HEAD without a body and rejects other methods", async () => {
  const head = await get("/index.html", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "13");
  assert.equal(await head.text(), "");
  assert.equal((await get("/missing", { method: "HEAD" })).status, 404);
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const res = await get("/index.html", { method, body: "x" });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  }
});

test("does not serve anything outside the web root", async () => {
  // fetch() normalises "..", so send raw request targets
  const { request } = await import("node:http");
  const raw = (target: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: target }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.on("error", reject);
    req.end();
  });
  for (const target of ["/../secret.txt", "/%2e%2e/secret.txt", "/js/../../secret.txt", "/..%2fsecret.txt", "/%2e%2e%2fsecret.txt",
    "/..%5csecret.txt", "/%00", "/index.html%00.png", "/link.txt", "/%ZZ"]) {
    const res = await raw(target);
    assert.notEqual(res.status, 200, target);
    assert.ok(!res.body.includes("top secret"), target);
  }
  assert.equal(resolveInside(root, "/../secret.txt"), null);
  assert.equal(resolveInside(root, "/js/app.js")?.endsWith("/js/app.js"), true);
});

test("a missing file is a 404", async () => {
  assert.equal((await get("/nope.js")).status, 404);
});
