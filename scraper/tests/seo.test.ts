import assert from "node:assert/strict";
import { test } from "node:test";
import * as seo from "../../seo.ts";

const SITE = "https://example.org/nb/";
const STAGES: seo.StageLabels = { en: { "in progress": "In progress" }, hy: { "in progress": "Կառուցվում է" } };
const META: seo.Meta = { generated: "2026-11-08", count: 2, sources: ["a.am", "b.am"] };
const ZARD: seo.Project = {
  id: "kp-201", title: "Zard residential area", title_am: "Զարդ", developer: "Zover Estates", region: "Kotayk",
  district: "Kotayk (other)", address: "Kanakeravan", lat: 40.25, lng: 44.52, kind: "Apartments", stage: "in progress",
  completion_text: "2028-12", usd_m2_min: 850, usd_m2_max: 963, amd_m2_min: 309000, amd_m2_max: 309000, usd_from: 40965,
  website: "https://www.zover.am/", developer_rep: { grade: "D", score: 46 },
};
const EVIL: seo.Project = {
  id: "x-1", title: `Evil </script><img src=x onerror=alert(1)> "q"`, developer: "<b>Dev</b>", region: "Yerevan",
  website: "javascript:alert(1)",
};

test("esc escapes markup and quotes", () => {
  assert.equal(seo.esc(`<a href="x">'&`), "&#60;a href=&#34;x&#34;&#62;&#39;&#38;");
  assert.equal(seo.esc(null), "");
});

test("jsonLd cannot close its script element", () => {
  const out = seo.jsonLd({ name: "</script><script>x()</script>" });
  assert.ok(!out.includes("</script>"));
  assert.deepEqual(JSON.parse(out), { name: "</script><script>x()</script>" });
});

test("siteUrl normalises the trailing slash and rejects other schemes", () => {
  assert.equal(seo.siteUrl(undefined), seo.DEFAULT_SITE_URL);
  assert.equal(seo.siteUrl("https://example.org/nb"), SITE);
  assert.equal(seo.siteUrl("https://example.org/nb///"), SITE);
  assert.throws(() => seo.siteUrl("ftp://example.org/"));
});

test("priceRange formats single values, ranges and missing prices", () => {
  assert.equal(seo.priceRange(850, 963), "$850–963/m²");
  assert.equal(seo.priceRange(850, 850), "$850/m²");
  assert.equal(seo.priceRange(null, 900), "$900/m²");
  assert.equal(seo.priceRange(null, null), null);
  assert.equal(seo.priceRange(309000, 347209, (n) => `${n.toLocaleString("en-US")} ֏`), "309,000–347,209 ֏/m²");
});

test("projectPath refuses ids that are not URL-safe", () => {
  assert.equal(seo.projectPath("kp-201"), "projects/kp-201.html");
  assert.throws(() => seo.projectPath("../x"));
});

test("projectPage shows the facts, links to the map and carries place JSON-LD", () => {
  const html = seo.projectPage(ZARD, META, STAGES, SITE);
  assert.match(html, /<link rel="canonical" href="https:\/\/example.org\/nb\/projects\/kp-201.html">/);
  assert.match(html, /href="..\/index.html\?lang=en#p=kp-201"/);
  assert.match(html, /\$850–963\/m²/);
  assert.match(html, /In progress · Կառուցվում է/);
  assert.match(html, /D \(46\/100\)/);
  const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)![1]!);
  assert.equal(ld["@type"], "ApartmentComplex");
  assert.equal(ld.alternateName, "Զարդ");
  assert.deepEqual(ld.geo, { "@type": "GeoCoordinates", latitude: 40.25, longitude: 44.52 });
  assert.ok(!("aggregateRating" in ld), "developer grades are not marked up as ratings");
});

test("projectPage escapes scraped text and drops non-http links", () => {
  const html = seo.projectPage(EVIL, META, STAGES, SITE);
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("<b>Dev"));
  assert.ok(!html.includes("javascript:"));
  assert.equal(html.match(/<\/script>/g)?.length, 1, "only the JSON-LD block closes a script");
});

test("projectsIndex links every project, grouped by region", () => {
  const html = seo.projectsIndex([ZARD, EVIL], META, STAGES, SITE);
  assert.match(html, /<h2>Kotayk \(1\)<\/h2>/);
  assert.match(html, /<a href="kp-201.html">Zard residential area<\/a>/);
  assert.match(html, /<a href="x-1.html">/);
});

test("headTags give canonical, hreflang pairs and the Dataset only on the map page", () => {
  const map = seo.headTags("index.html", META, SITE);
  assert.match(map, /hreflang="en" href="https:\/\/example.org\/nb\/\?lang=en"/);
  assert.match(map, /"@type":"Dataset"/);
  assert.match(map, /db\/armenia-new-builds.sqlite/);
  const an = seo.headTags("analytics.html", META, SITE);
  assert.match(an, /<link rel="canonical" href="https:\/\/example.org\/nb\/analytics.html">/);
  assert.ok(!an.includes("Dataset"));
});

test("injectSeo places head tags and body text, and fails on a page without them", () => {
  const out = seo.injectSeo(`<html><head><title>t</title></head><body class="a">x</body></html>`, "<meta name=x>", "<p>s</p>");
  assert.equal(out, `<html><head><title>t</title><meta name=x>\n</head><body class="a">\n<p>s</p>x</body></html>`);
  assert.throws(() => seo.injectSeo("<p>no head</p>", "", ""));
});

test("sitemap lists the pages and every project with the data date", () => {
  const xml = seo.sitemap([ZARD], META, SITE);
  assert.match(xml, /<loc>https:\/\/example.org\/nb\/<\/loc><lastmod>2026-11-08<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/example.org\/nb\/projects\/kp-201.html<\/loc>/);
  assert.equal(xml.match(/<url>/g)?.length, 4);
});

test("llms files describe the dataset and list each project once", () => {
  assert.match(seo.llmsTxt(META, SITE), /^# Armenia new builds\n\n> .*2 projects/);
  const full = seo.llmsFullTxt([ZARD, EVIL], META, STAGES, SITE);
  assert.match(full, /- \[Zard residential area\]\(https:\/\/example.org\/nb\/projects\/kp-201.html\): Apartments in Kotayk \(other\), Kotayk, Armenia by Zover Estates/);
  assert.equal(full.match(/^- \[/gm)?.length, 2);
  assert.equal(seo.seoFiles([ZARD, EVIL], META, STAGES, SITE).length, 7);
});

test("indexNowBody lists the sitemap pages under the site with the key file location", () => {
  const body = seo.indexNowBody(seo.sitemap([ZARD], META, SITE), SITE);
  assert.equal(body.host, "example.org");
  assert.equal(body.keyLocation, `${SITE}${seo.INDEXNOW_KEY}.txt`);
  assert.equal(body.urlList.length, 4);
  assert.ok(body.urlList.every((u) => u.startsWith(SITE)));
  assert.throws(() => seo.indexNowBody(seo.sitemap([ZARD], META, SITE), "https://other.org/"));
  const key = seo.seoFiles([ZARD], META, STAGES, SITE).find((f) => f.path === `${seo.INDEXNOW_KEY}.txt`);
  assert.equal(key?.content, seo.INDEXNOW_KEY);
});
