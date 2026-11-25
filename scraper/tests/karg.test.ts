import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as fetch from "../fetch.ts";
import * as karg from "../karg.ts";

const PAGES: Record<string, string> = {
  "https://karg.am/search?q=%D4%BF%D5%A1%D5%BA%D5%AB%D5%BF%D5%A1%D5%AC%20%D4%B2%D5%AB%D5%AC%D5%A4": `
<a class="k-row" href="/company/00144692?lang=hy"><strong>«ԿԱՊԻՏԱԼ &amp; ԲԻԼԴ» ՍՊԸ</strong><small>Գործող · ՍՊԸ · ԵՐԵՎԱՆ, ԱՐԱԲԿԻՐ 5 · 41.20 Շենքերի շինարարություն</small></a>
<a class="k-row" href="/company/00200001"><strong>Այլ</strong><small>Չգործող · x</small></a>
<a class="k-row" href="/company/00300002?x=1"><small>Ոչ գործող</small>body</a>`,
  "https://karg.am/company/00144692?lang=hy": `
<h1 class="t">«ԿԱՊԻՏԱԼ &amp; ԲԻԼԴ» ՍՊԸ <span class="badge">ՀՀ · Գործող</span></h1>
<dl class="k-facts">
<dt>Կարգավիճակ</dt>
<dd class="s">Գործող</dd>
<dt>Կազմակերպաիրավական ձև</dt><dd>Սահմանափակ պատասխանատվությամբ ընկերություն</dd>
<dt>Գրանցման ամսաթիվ</dt><dd>19/02/2012</dd>
<dt>Իրավաբանական հասցե</dt><dd>ԵՐԵՎԱՆ,&nbsp;Արաբկիր 5</dd>
<dt>NACE ծածկագիր</dt><dd>41.20</dd>
<dt>Տնօրեն</dt><dd>Արամ Արամյան</dd>
<dt>Վճարված հարկեր</dt><dd>1 234 567 ֏</dd>
</dl>
<!-- Founders -->
<section><div class="k-founder-card"><a href="/founder/c8960556deb4?lang=hy" class="x">Արամ <b>Արամյան</b></a><div class="k-fn-val">60.5</div></div>
</div>
<div class="k-founder-card"><a href="/founder/aabbcc">Բ Բ</a></div>
</div>
</section>
<section><h2>Կապված Ընկերություններ</h2><p>Ընդհանուր հիմնադիր: 3</p><p>Ընդհանուր հասցե: 12</p></section>
<div>Դատական գործեր</div>
<div class="k-court-value">7</div>`,
  "https://karg.am/company/00000001?lang=hy": "<html>nothing</html>",
  "https://karg.am/company/00000002?lang=hy": `<dl class="k-facts"><dt>Կարգավիճակ</dt><dd>Չգործող</dd><dt>Ղեկավար</dt><dd>X</dd><dt>Վճարված հարկեր</dt><dd>—</dd></dl>`,
  "https://karg.am/founder/c8960556deb4?lang=hy": `
<h1>Արամ Արամյան <span>ՀՀ</span></h1>
<a href="/company/00144692?lang=hy" class="c"><strong>«ԿԱՊԻՏԱԼ ԲԻԼԴ» ՍՊԸ</strong><small>Գործող</small><small>Երևան, Արաբկիր · 19/02/2012</small><span>Հիմնադիր (60.5%)</span></a>
<a href="/company/00200001"><strong>Այլ ՍՊԸ</strong><small class="s">Չգործող</small> Տնօրեն</a>
<a href="/company/00300003"><strong></strong></a>
<a href="/company/00400004">Plain name Ղեկավար ( 12.345%)</a>
<section>Կապակցված անձինք
<a href="/founder/abc123?x"><strong>Պետրոս Պետրոսյան</strong><small>Հիմնադիր</small></a>
<a href="/founder/def456">Ոչ ոք</a>
</section><footer>x</footer>`,
};

function stubPages(t: import("node:test").TestContext): string[] {
  const asked: string[] = [];
  t.mock.method(fetch.client, "request", async (url: string) => {
    asked.push(url);
    const page = PAGES[url];
    if (page === undefined) throw new fetch.HTTPError(url, 403);
    return page;
  });
  karg.paths.cacheDir = mkdtempSync(join(tmpdir(), "karg-"));
  return asked;
}

test("search reads the result rows", async (t) => {
  stubPages(t);
  const hits = await karg.search("Կապիտալ Բիլդ");
  assert.deepEqual(hits, [
    { tax_id: "00144692", name: "«ԿԱՊԻՏԱԼ & ԲԻԼԴ» ՍՊԸ", status: "active", address: "ԵՐԵՎԱՆ, ԱՐԱԲԿԻՐ 5", nace: "41.20 Շենքերի շինարարություն",
      url: "https://karg.am/company/00144692?lang=hy" },
    { tax_id: "00200001", name: "Այլ", status: "inactive", address: null, nace: null, url: "https://karg.am/company/00200001?lang=hy" },
    { tax_id: "00300002", name: "", status: "inactive", address: null, nace: null, url: "https://karg.am/company/00300002?lang=hy" },
  ]);
  assert.equal((await karg.search("Կապիտալ Բիլդ", 1)).length, 1);
});

test("company reads facts, founders, link hints and court cases; pages are cached on disk", async (t) => {
  const asked = stubPages(t);
  const c = await karg.company("00144692");
  assert.deepEqual(c, {
    tax_id: "00144692", name: "«ԿԱՊԻՏԱԼ & ԲԻԼԴ» ՍՊԸ", status: "active", status_text: "Գործող",
    form: "Սահմանափակ պատասխանատվությամբ ընկերություն", registered: "2012-02-19", address: "ԵՐԵՎԱՆ, Արաբկիր 5", nace: "41.20",
    director: "Արամ Արամյան",
    founders: [{ key: "c8960556deb4", name: "Արամ Արամյան", share: 60.5, url: "https://karg.am/founder/c8960556deb4?lang=hy" },
      { key: "aabbcc", name: "Բ Բ", share: null, url: "https://karg.am/founder/aabbcc?lang=hy" }],
    taxes_amd: 1234567, court_cases: 7, link_hints: { shared_founder: 3, shared_address: 12 },
    url: "https://karg.am/company/00144692?lang=hy", source: karg.SOURCE_NOTE,
  });
  await karg.company("00144692");
  assert.equal(asked.length, 1);
  assert.equal(readdirSync(karg.paths.cacheDir).length, 1);
});

test("company without a facts table is null; an inactive one without taxes keeps nulls", async (t) => {
  stubPages(t);
  assert.equal(await karg.company("00000001"), null);
  const c = await karg.company("00000002");
  assert.equal(c!.status, "inactive");
  assert.equal(c!.director, "X");
  assert.equal(c!.taxes_amd, null);
  assert.equal(c!.court_cases, null);
  assert.deepEqual(c!.link_hints, {});
});

test("a refused request gives an empty page, which is no company", async (t) => {
  stubPages(t);
  t.mock.method(console, "error", () => undefined);
  assert.equal(await karg.company("99999999"), null);
  assert.deepEqual(await karg.search("unknown"), []);
});

test("founder lists the person's companies and the people they share companies with", async (t) => {
  stubPages(t);
  const f = (await karg.founder("c8960556deb4"))!;
  assert.deepEqual(f.companies, [
    { tax_id: "00144692", name: "«ԿԱՊԻՏԱԼ ԲԻԼԴ» ՍՊԸ", status: "active", role: "founder", share: 60.5, address: "Երևան, Արաբկիր",
      registered: "2012-02-19", url: "https://karg.am/company/00144692?lang=hy" },
    { tax_id: "00200001", name: "Այլ ՍՊԸ", status: "inactive", role: "director", share: null, address: null, registered: null,
      url: "https://karg.am/company/00200001?lang=hy" },
    { tax_id: "00400004", name: "Plain name Ղեկավար ( 12.345%)", status: null, role: "director", share: null, address: null, registered: null,
      url: "https://karg.am/company/00400004?lang=hy" },
  ]);
  assert.deepEqual(f.related_people, [
    { key: "abc123", name: "Պետրոս Պետրոսյան", role: "founder", url: "https://karg.am/founder/abc123?lang=hy" },
    { key: "def456", name: "Ոչ ոք", role: null, url: "https://karg.am/founder/def456?lang=hy" },
  ]);
  assert.equal(f.name, "Արամ Արամյան");
});

test("public_url swaps karg.am company pages for the state register and drops other karg.am links", () => {
  assert.equal(karg.publicUrl("https://karg.am/company/00123?lang=hy"), "https://e-register.moj.am/hy/search/companies?query=00123");
  assert.equal(karg.publicUrl("http://www.karg.am/company/9"), "https://e-register.moj.am/hy/search/companies?query=9");
  assert.equal(karg.publicUrl("https://karg.am/founder/abc"), null);
  assert.equal(karg.publicUrl("https://a.am"), "https://a.am");
  assert.equal(karg.publicUrl(null), null);
  assert.equal(karg.publicUrl(""), "");
});

test("url builders", () => {
  assert.equal(karg.companyUrl("1"), "https://karg.am/company/1?lang=hy");
  assert.equal(karg.founderUrl("k"), "https://karg.am/founder/k?lang=hy");
  assert.equal(karg.searchUrl("a b/c&d"), "https://karg.am/search?q=a%20b/c%26d");
});
