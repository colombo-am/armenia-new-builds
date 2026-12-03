/**
 * Tell IndexNow engines (Bing, Yandex, Seznam, Naver…) about every page in a built site's sitemap.
 *
 * Usage: node indexnow.ts [--dir dist]   (the site URL comes from SITE_URL, default the Pages address)
 *
 * Exits 0 when the engine accepts the list (200 or 202) and 1 otherwise; the deploy treats a failure
 * as a warning, since the sitemap still reaches the engines on their own schedule.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { indexNowBody, siteUrl } from "./seo.ts";

const ENDPOINT = "https://api.indexnow.org/indexnow";

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { dir: { type: "string", default: "dist" } } });
  try {
    const body = indexNowBody(readFileSync(join(values.dir!, "sitemap.xml"), "utf8"), siteUrl(process.env.SITE_URL));
    const res = await fetch(ENDPOINT, {
      method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    console.log(`IndexNow: ${res.status} for ${body.urlList.length} pages`);
    return res.status === 200 || res.status === 202 ? 0 : 1;
  } catch (e) {
    process.stderr.write(`IndexNow failed: ${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main();
