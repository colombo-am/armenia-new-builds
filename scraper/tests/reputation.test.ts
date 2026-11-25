import assert from "node:assert/strict";
import { test } from "node:test";
import * as R from "../reputation.ts";

const today = "2026-11-08";
const projects = [
  { stage: "finished", info_score: 80, sources: [{ name: "myhome.am" }], price_confidence: "high" },
  { stage: "stalled", info_score: 50 },
  { stage: "in progress", completion: "2026-06-30", info_score: 65 },
  { stage: "just started", completion: "2027-06-30" },
];

test("score without research is limited and neutral on the legal side", () => {
  assert.deepEqual(R.scoreDeveloper(projects, null, { today }), {
    score: 42, grade: "D", data: "limited",
    components: { track_record: 6, delivery: 6, legal: 15.0, validation: 10, transparency: 4.9 },
    flags: ["1 stalled project(s)", "1 project(s) past completion date", "court records not checked yet"],
  });
});

test("court records and news issues cost points, scaled by portfolio size", () => {
  const research = { confidence: "high", founded_year: 2012,
    court: { respondent: 40, respondent_by_individuals: 9, bankruptcy_as_debtor: 0, criminal: 1 }, news_issues: [{ url: "x" }] };
  assert.deepEqual(R.scoreDeveloper(projects, research, { today }), {
    score: 30, grade: "E", data: "full",
    components: { track_record: 9.0, delivery: 6, legal: 0.0, validation: 10, transparency: 4.9 },
    flags: ["1 stalled project(s)", "1 project(s) past completion date", "criminal case(s): 1", "9 lawsuit(s) by individuals", "1 negative news item(s)"],
  });
});

test("founding year falls back to the earliest registered legal entity; empty portfolios score", () => {
  const r = R.scoreDeveloper([], { confidence: "low", legal_entities: [{ registered_year: 2005 }, { registered_year: "x" }] }, { today });
  assert.deepEqual(r.components, { track_record: 10.0, delivery: 20, legal: 30.0, validation: 0, transparency: 0.0 });
  assert.equal(r.score, 60);
  assert.equal(r.grade, "C");
  assert.equal(R.scoreDeveloper([], null, { today }).score, 20 + 15 + 0);
});

test("counts given as strings or floats are truncated like int()", () => {
  const r = R.scoreDeveloper([], { court: { bankruptcy_as_debtor: "2", criminal: 1.9 }, confidence: "high" }, { today });
  assert.deepEqual(r.flags, ["bankruptcy case(s) as debtor: 2", "criminal case(s): 1"]);
});

test("research keys ignore case, brackets, legal words and punctuation", () => {
  assert.equal(R.researchKey("«Ararat» Construction LLC (old) ՍՊԸ ООО"), "araratսպը");
  assert.equal(R.researchKey("Ա-Բ Group"), "աբ");
  assert.equal(R.researchKey(null), "");
});

test("find_research tries the exact name, then the loose keys of every developer name", () => {
  const research: R.Research = new Map([["Acme", { developer: "Acme" }], ["beta", { developer: "Beta LLC" }]]);
  assert.equal(R.findResearch(research, "Acme", [])?.["developer"], "Acme");
  assert.equal(R.findResearch(research, "x", [{ developer: "BETA Group" }])?.["developer"], "Beta LLC");
  assert.equal(R.findResearch(research, "x", [{ developer: "ab" }]), null);
});

test("load_research keeps the highest-confidence record per key", () => {
  const research = R.loadResearch();
  assert.ok(research.size > 0);
  for (const [key, r] of research) assert.ok(key === r["developer"] || key === R.researchKey(r["developer"]));
});

test("public_research is null for nothing and links karg.am companies to the state register", () => {
  assert.equal(R.publicResearch(null), null);
  assert.equal(R.publicResearch({}), null);
  const r = R.publicResearch({
    developer: "D", legal_entities: [{ name_hy: "«Ա» ՍՊԸ", tax_id: "001", source_url: "https://karg.am/company/001" }],
    court: { total: 2, notable: [{ case_number: "Z/9", url: "http://c" }] },
    news_issues: [{ url: "https://karg.am/company/55", t: 1 }, { url: "https://karg.am/x" }, { url: "https://a.am" }, {}],
  })!;
  assert.deepEqual(r["legal_entities"], [{ name_hy: "«Ա» ՍՊԸ", name_en: null, tax_id: "001", form: null, registered_year: null,
    source_url: null, registry_url: "https://e-register.moj.am/hy/search/companies?query=001" }]);
  assert.deepEqual(r["notable_cases"], [{ case_number: "Z/9", url: "http://c" }]);
  assert.deepEqual(r["news_issues"].map((n: any) => n.url), ["https://e-register.moj.am/hy/search/companies?query=55", "https://a.am"]);
  assert.equal(r["verify_links"][0].note.includes("«Ա ՍՊԸ»"), true);
  assert.equal(r["verify_links"][1].url, "https://www.google.com/search?q=%22D%22+%D5%AF%D5%A1%D5%BC%D5%B8%D6%82%D6%81%D5%A1%D5%BA%D5%A1%D5%BF%D5%B8%D5%B2+OR+%D0%B7%D0%B0%D1%81%D1%82%D1%80%D0%BE%D0%B9%D1%89%D0%B8%D0%BA+OR+developer&tbm=nws");
  assert.equal(r["notes"], null);
});

test("register_url encodes the query", () => {
  assert.equal(R.registerUrl(null), null);
  assert.equal(R.registerUrl("a b&c"), "https://e-register.moj.am/hy/search/companies?query=a+b%26c");
});
