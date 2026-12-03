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
/** A fresh deploy's key file can take a minute to reach every Pages edge; IndexNow answers 403 until then. */
const ATTEMPTS = 4;
const RETRY_MS = 30_000;

async function send(body: object): Promise<number> {
  const res = await fetch(ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return res.status;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { dir: { type: "string", default: "dist" } } });
  try {
    const body = indexNowBody(readFileSync(join(values.dir!, "sitemap.xml"), "utf8"), siteUrl(process.env.SITE_URL));
    for (let attempt = 1; ; attempt++) {
      const status = await send(body);
      console.log(`IndexNow: ${status} for ${body.urlList.length} pages (attempt ${attempt})`);
      if (status === 200 || status === 202) return 0;
      if (status !== 403 || attempt === ATTEMPTS) return 1;
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  } catch (e) {
    process.stderr.write(`IndexNow failed: ${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main();
