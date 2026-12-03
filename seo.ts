/**
 * Search-engine and LLM files for the static build: head tags and a no-JS summary for the two pages,
 * one plain HTML page per project (the map only knows projects as `#p=<id>`, which crawlers cannot
 * index), a project list, sitemap.xml, llms.txt and llms-full.txt.
 *
 * Everything here is pure: build.ts reads projects.json and the dictionaries, calls these functions and
 * writes the results into dist/. Project text comes from scraped web pages, so every value is escaped.
 */

/** Public address of the deployed site, with a trailing slash; `SITE_URL` overrides it. */
export const DEFAULT_SITE_URL = "https://colombo-am.github.io/armenia-new-builds/";

export interface DeveloperRep { score?: number | null; grade?: string | null }
export interface Project {
  id: string;
  title: string;
  title_am?: string | null;
  developer?: string | null;
  region?: string | null;
  district?: string | null;
  address?: string | null;
  address_am?: string | null;
  lat?: number | null;
  lng?: number | null;
  kind?: string | null;
  stage?: string | null;
  completion_text?: string | null;
  completion_year?: number | null;
  floors?: string | null;
  usd_m2_min?: number | null;
  usd_m2_max?: number | null;
  amd_m2_min?: number | null;
  amd_m2_max?: number | null;
  usd_from?: number | null;
  sold_out?: boolean | null;
  website?: string | null;
  developer_rep?: DeveloperRep | null;
}
export interface Meta { generated?: string | null; count?: number | null; sources?: string[] }
/** Stage labels from web/i18n/{en,am}.json (`stage` section). */
export interface StageLabels { en: Record<string, string>; hy: Record<string, string> }
export interface PageFile { path: string; content: string }

const PROJECTS_DIR = "projects";
/** IndexNow key (public by design): served as `<key>.txt` so Bing, Yandex and others accept our pings. */
export const INDEXNOW_KEY = "c667b429aafef1b8d0b467af423bb510";
const MAX_DESCRIPTION = 300;

/** Escape text for HTML element content and quoted attribute values. */
export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** JSON for a `<script type="application/ld+json">` block; `<` is escaped so no value can close the script. */
export function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** The site URL with exactly one trailing slash. */
export function siteUrl(raw: string | undefined): string {
  const url = new URL(raw?.trim() || DEFAULT_SITE_URL);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`SITE_URL must be http(s): ${raw}`);
  return url.href.replace(/\/*$/, "/");
}

/** Only http(s) links are shown; anything else (javascript:, data:) is dropped. */
function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const amd = (n: number) => `${Math.round(n).toLocaleString("en-US")} ֏`;

/** "$850–963/m²", "309,000–347,209 ֏/m²", "$850/m²" or null. */
export function priceRange(min?: number | null, max?: number | null, fmt: (n: number) => string = usd): string | null {
  if (!min && !max) return null;
  const lo = min || max!, hi = max || min!;
  return lo === hi ? `${fmt(lo)}/m²` : `${fmt(lo).replace(/ ֏$/, "")}–${fmt(hi).replace(/^\$/, "")}/m²`;
}

/** Path of a project's page inside the site, e.g. "projects/kp-201.html". */
export function projectPath(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`project id is not URL-safe: ${id}`);
  return `${PROJECTS_DIR}/${id}.html`;
}

/** One-sentence plain description of a project, from the facts only. */
export function projectSummary(p: Project, stages: StageLabels): string {
  const where = [p.district && p.district !== p.region ? p.district : null, p.region].filter(Boolean).join(", ");
  const parts = [`${p.kind || "New build"}${where ? ` in ${where}` : ""}, Armenia`];
  if (p.developer) parts.push(`by ${p.developer}`);
  const stage = p.stage ? stages.en[p.stage] : null;
  const facts = [stage, p.completion_text || p.completion_year ? `completion ${p.completion_text || p.completion_year}` : null,
    priceRange(p.usd_m2_min, p.usd_m2_max), p.sold_out ? "sold out" : null].filter(Boolean);
  return `${p.title}: ${parts.join(" ")}${facts.length ? ` — ${facts.join(", ")}` : ""}.`.slice(0, MAX_DESCRIPTION);
}

function factRows(p: Project, stages: StageLabels): [string, string, string][] {
  const rep = p.developer_rep;
  const rows: [string, string, string | null | undefined][] = [
    ["Developer", "Կառուցապատող", p.developer],
    ["Developer rating", "Կառուցապատողի վարկանիշ", rep?.grade ? `${rep.grade}${rep.score != null ? ` (${rep.score}/100)` : ""}` : null],
    ["Type", "Տեսակ", p.kind],
    ["Region", "Մարզ", p.region],
    ["District", "Շրջան", p.district !== p.region ? p.district : null],
    ["Address", "Հասցե", [p.address_am, p.address].filter(Boolean).join(" · ")],
    ["Stage", "Փուլ", p.stage ? `${stages.en[p.stage] ?? p.stage} · ${stages.hy[p.stage] ?? p.stage}` : null],
    ["Completion", "Հանձնում", p.completion_text || (p.completion_year ? String(p.completion_year) : null)],
    ["Floors", "Հարկեր", p.floors],
    ["Price per m² (USD)", "Գինը մ²-ի համար (USD)", priceRange(p.usd_m2_min, p.usd_m2_max)],
    ["Price per m² (AMD)", "Գինը մ²-ի համար (AMD)", priceRange(p.amd_m2_min, p.amd_m2_max, amd)],
    ["Apartments from", "Բնակարաններ՝ սկսած", p.usd_from ? usd(p.usd_from) : null],
    ["Sales", "Վաճառք", p.sold_out ? "Sold out · Վաճառված է" : null],
  ];
  return rows.filter((r): r is [string, string, string] => Boolean(r[2]));
}

function placeLd(p: Project, url: string) {
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org", "@type": "ApartmentComplex", name: p.title, url,
    address: { "@type": "PostalAddress", addressCountry: "AM", addressRegion: p.region ?? undefined, streetAddress: p.address ?? undefined },
  };
  if (p.title_am) ld.alternateName = p.title_am;
  if (p.lat != null && p.lng != null) ld.geo = { "@type": "GeoCoordinates", latitude: p.lat, longitude: p.lng };
  return ld;
}

/** Shared document shell of the generated pages: escaped head tags, a little CSS, the body. */
function shell(o: { lang: string; title: string; description: string; canonical: string; ld: unknown; body: string }): string {
  return `<!doctype html>
<html lang="${o.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(o.title)}</title>
  <meta name="description" content="${esc(o.description)}">
  <link rel="canonical" href="${esc(o.canonical)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${esc(o.title)}">
  <meta property="og:description" content="${esc(o.description)}">
  <meta property="og:url" content="${esc(o.canonical)}">
  <script type="application/ld+json">${jsonLd(o.ld)}</script>
  <style>body{font:16px/1.5 system-ui,"Noto Sans Armenian",sans-serif;max-width:46rem;margin:0 auto;padding:1rem;color:#1d1d1f;background:#fff}
a{color:#0b57d0}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.35rem .5rem;border-bottom:1px solid #ddd}
th{font-weight:600;width:40%}.muted{color:#555;font-size:.9rem}ul.cols{columns:2 18rem;padding-left:1.2rem}</style>
</head>
<body>
${o.body}
</body>
</html>
`;
}

/** The static page of one project; links back to the map with the project selected. */
export function projectPage(p: Project, meta: Meta, stages: StageLabels, site: string): string {
  const url = site + projectPath(p.id);
  const hash = `#p=${encodeURIComponent(p.id)}`;
  const web = safeHref(p.website);
  const rows = factRows(p, stages).map(([en, hy, v]) => `    <tr><th>${esc(en)} <span lang="hy" class="muted">${esc(hy)}</span></th><td>${esc(v)}</td></tr>`).join("\n");
  const body = `<p class="muted"><a href="../index.html">Armenia new builds map</a> › <a href="index.html">All projects</a></p>
<h1>${esc(p.title)}${p.title_am ? ` <span lang="hy">${esc(p.title_am)}</span>` : ""}</h1>
<p>${esc(projectSummary(p, stages))}</p>
<table>
${rows}
</table>
<p><a href="${esc(`../index.html?lang=en${hash}`)}">Open on the map</a> · <a href="${esc(`../index.html${hash}`)}" hreflang="hy" lang="hy">Բացել քարտեզի վրա</a>${web ? ` · <a href="${esc(web)}" rel="nofollow noopener">Developer's website</a>` : ""}</p>
<p class="muted">Asking prices published by developers and aggregators, reconciled across sources; data as of ${esc(meta.generated ?? "")}. Licence: CC BY 4.0, credit "Colombo — Armenia new builds".</p>`;
  return shell({ lang: "en", title: `${p.title} — new build in ${p.region || "Armenia"} | Armenia new builds`,
    description: projectSummary(p, stages), canonical: url, ld: placeLd(p, url), body });
}

/** All projects grouped by region, each linking to its page: the crawl path to the project pages. */
export function projectsIndex(projects: Project[], meta: Meta, stages: StageLabels, site: string): string {
  const byRegion = new Map<string, Project[]>();
  for (const p of [...projects].sort((a, b) => a.title.localeCompare(b.title))) {
    const r = p.region || "Other";
    byRegion.set(r, [...(byRegion.get(r) ?? []), p]);
  }
  const sections = [...byRegion].sort(([a], [b]) => a.localeCompare(b)).map(([region, ps]) => `<h2>${esc(region)} (${ps.length})</h2>
<ul class="cols">
${ps.map((p) => `  <li><a href="${esc(`${p.id}.html`)}">${esc(p.title)}</a>${p.developer ? ` <span class="muted">· ${esc(p.developer)}</span>` : ""}</li>`).join("\n")}
</ul>`).join("\n");
  const description = `All ${projects.length} public new-building projects in Armenia with prices per m², construction stage, completion and developer ratings, data as of ${meta.generated ?? ""}.`;
  const url = `${site}${PROJECTS_DIR}/`;
  const ld = { "@context": "https://schema.org", "@type": "CollectionPage", name: "All new-building projects in Armenia", url, description };
  const body = `<p class="muted"><a href="../index.html">Armenia new builds map</a> · <a href="../analytics.html">Analytics</a></p>
<h1>New builds in Armenia <span lang="hy">Նորակառույցներ Հայաստանում</span></h1>
<p>${esc(description)}</p>
${sections}`;
  return shell({ lang: "en", title: "All new-building projects in Armenia | Armenia new builds", description, canonical: url, ld, body });
}

/** WebSite + Dataset JSON-LD for the map page (Google Dataset Search reads the Dataset). */
export function datasetLd(meta: Meta, site: string) {
  return [
    { "@context": "https://schema.org", "@type": "WebSite", name: "Armenia new builds", alternateName: "Նորակառույցներ Հայաստանում", url: site, inLanguage: ["hy", "en"] },
    {
      "@context": "https://schema.org", "@type": "Dataset", name: "New-building projects in Armenia",
      description: `Every public new-building project in Armenia (${meta.count ?? "?"} projects): location, developer, construction stage, completion, asking prices per m² reconciled across ${meta.sources?.length ?? "many"} sources, and a developer reputation rating.`,
      url: site, license: "https://creativecommons.org/licenses/by/4.0/", isAccessibleForFree: true,
      creator: { "@type": "Organization", name: "Colombo", url: "https://colombo-am.github.io/" },
      dateModified: meta.generated ?? undefined, spatialCoverage: { "@type": "Place", name: "Armenia" },
      distribution: [
        { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: `${site}data/projects.json` },
        { "@type": "DataDownload", encodingFormat: "application/vnd.sqlite3", contentUrl: `${site}db/armenia-new-builds.sqlite` },
      ],
    },
  ];
}

/**
 * Head tags (description, canonical, hreflang, Open Graph, JSON-LD) for one of the two app pages.
 * @param page "index.html" or "analytics.html"
 */
export function headTags(page: string, meta: Meta, site: string): string {
  const base = page === "index.html" ? site : site + page;
  const description = page === "index.html"
    ? `Map of all ${meta.count ?? ""} new-building projects in Armenia with asking prices per m², construction stage, completion dates, contacts and developer ratings. Նորակառույցների քարտեզ՝ գներով և կառուցապատողների վարկանիշով.`
    : `Analytics of new builds in Armenia: prices per m² by district, delivery pipeline, construction stages and developer ratings across ${meta.count ?? ""} projects.`;
  const tags = [
    `<meta name="description" content="${esc(description)}">`,
    `<link rel="canonical" href="${esc(base)}">`,
    `<link rel="alternate" hreflang="hy" href="${esc(base)}">`,
    `<link rel="alternate" hreflang="en" href="${esc(`${base}?lang=en`)}">`,
    `<link rel="alternate" hreflang="x-default" href="${esc(base)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Armenia new builds">`,
    `<meta property="og:url" content="${esc(base)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<link rel="sitemap" type="application/xml" href="${esc(`${site}sitemap.xml`)}">`,
  ];
  if (page === "index.html") tags.push(`<script type="application/ld+json">${jsonLd(datasetLd(meta, site))}</script>`);
  return tags.map((t) => `  ${t}`).join("\n");
}

/** Plain text for readers without JavaScript (most LLM crawlers): what the page is and where the data is. */
export function noscriptSummary(meta: Meta): string {
  return `  <noscript><section class="noscript-summary">
    <h2>New builds in Armenia</h2>
    <p>${esc(meta.count ?? "")} public new-building projects with asking prices per m², construction stage, completion and developer ratings, data as of ${esc(meta.generated ?? "")}. The map needs JavaScript; the same data is available as <a href="projects/index.html">a list of all projects</a>, <a href="data/projects.json">projects.json</a> and <a href="db/armenia-new-builds.sqlite">an SQLite database</a> (<a href="db/db.md">documentation</a>), under CC BY 4.0.</p>
  </section></noscript>`;
}

/** Insert head tags before `</head>` and the no-JS summary right after `<body…>`; fails if either is missing. */
export function injectSeo(html: string, head: string, body: string): string {
  if (!/<\/head>/i.test(html) || !/<body[^>]*>/i.test(html)) throw new Error("page has no </head> or <body>");
  return html.replace(/<\/head>/i, `${head}\n</head>`).replace(/<body[^>]*>/i, (m) => `${m}\n${body}`);
}

/** sitemap.xml for the two pages, the project list and every project page. */
export function sitemap(projects: Project[], meta: Meta, site: string): string {
  const lastmod = meta.generated && /^\d{4}-\d{2}-\d{2}$/.test(meta.generated) ? `<lastmod>${meta.generated}</lastmod>` : "";
  const urls = [site, `${site}analytics.html`, `${site}${PROJECTS_DIR}/`, ...projects.map((p) => site + projectPath(p.id))];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(u)}</loc>${lastmod}</url>`).join("\n")}
</urlset>
`;
}

/** llms.txt (llmstxt.org): what the site is and links to the pages, data and documentation. */
export function llmsTxt(meta: Meta, site: string): string {
  return `# Armenia new builds

> Every public new-building project in Armenia (${meta.count ?? "?"} projects, data as of ${meta.generated ?? "?"}) on one map, with asking prices per m² reconciled across ${meta.sources?.length ?? "many"} developer and aggregator sources, construction stage, completion dates, contacts and a developer reputation rating. Open data under CC BY 4.0 by Colombo; credit "Colombo — Armenia new builds".

The interactive pages need JavaScript; the project list, the per-project pages and the data files below do not.

## Pages
- [All projects](${site}projects/): every project grouped by region, each with its own page
- [Map](${site}): interactive map (Armenian by default; [English](${site}?lang=en)); a project opens with \`#p=<id>\`
- [Analytics](${site}analytics.html): prices by district, delivery pipeline, stages, developer ratings, ownership graph

## Data
- [projects.json](${site}data/projects.json): the full dataset the map reads
- [SQLite database](${site}db/armenia-new-builds.sqlite): the same data in SQL form
- [Database documentation](${site}db/db.md): fields, definitions, caveats and example queries
- [Full project list as text](${site}llms-full.txt): one line per project

## Optional
- [Source code](https://github.com/colombo-am/armenia-new-builds)
- [Colombo open data projects](https://colombo-am.github.io/)
`;
}

/** llms-full.txt: one Markdown line of facts per project, sorted by region and name. */
export function llmsFullTxt(projects: Project[], meta: Meta, stages: StageLabels, site: string): string {
  const lines = [...projects].sort((a, b) => (a.region ?? "").localeCompare(b.region ?? "") || a.title.localeCompare(b.title))
    .map((p) => `- [${p.title.replace(/[[\]]/g, "")}](${site}${projectPath(p.id)}): ${projectSummary(p, stages).slice(p.title.length + 2)}`);
  return `# Armenia new builds — all projects

Data as of ${meta.generated ?? "?"}; asking prices in USD per m². Licence CC BY 4.0, credit "Colombo — Armenia new builds".

${lines.join("\n")}
`;
}

/** The page addresses listed in a sitemap.xml. */
export function sitemapUrls(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!.replace(/&#38;/g, "&"));
}

/**
 * IndexNow request body for every page in the sitemap; the key file sits at the site root, so only
 * addresses under the site are accepted.
 */
export function indexNowBody(xml: string, site: string) {
  const urlList = sitemapUrls(xml).filter((u) => u.startsWith(site));
  if (!urlList.length) throw new Error("sitemap lists no pages under the site URL");
  return { host: new URL(site).host, key: INDEXNOW_KEY, keyLocation: `${site}${INDEXNOW_KEY}.txt`, urlList };
}

/** Every generated file, paths relative to the site root. */
export function seoFiles(projects: Project[], meta: Meta, stages: StageLabels, site: string): PageFile[] {
  return [
    ...projects.map((p) => ({ path: projectPath(p.id), content: projectPage(p, meta, stages, site) })),
    { path: `${PROJECTS_DIR}/index.html`, content: projectsIndex(projects, meta, stages, site) },
    { path: "sitemap.xml", content: sitemap(projects, meta, site) },
    { path: "llms.txt", content: llmsTxt(meta, site) },
    { path: "llms-full.txt", content: llmsFullTxt(projects, meta, stages, site) },
    { path: `${INDEXNOW_KEY}.txt`, content: INDEXNOW_KEY },
  ];
}
