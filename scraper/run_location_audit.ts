/** Reverse-geocode every project pin and compare with its stated address -> scraper/location_audit.json. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeText } from "./fetch.ts";
import { distanceToStreet, reverse, streetMatches } from "./geo_audit.ts";
import { pyCompare, pyDumps, pyRound } from "./pycompat.ts";
import { translit } from "./build_dataset.ts";

const ROOT = dirname(fileURLToPath(import.meta.url));

type Project = Record<string, any>;

export async function main(): Promise<number> {
  const projects: Project[] = JSON.parse(readFileSync(join(ROOT, "..", "web", "data", "projects.json"), "utf8")).projects;
  const rows: Record<string, unknown>[] = [];
  for (const [i, p] of projects.entries()) {
    const rev = await reverse(p["lat"], p["lng"]);
    const addrs: (string | null | undefined)[] = [...(p["geo_obs"] || []).filter((o: Project) => o["address"]).map((o: Project) => o["address"]), p["address"]];
    const verdicts = addrs.filter(Boolean).map((a) => streetMatches(a, rev, translit));
    const match = verdicts.includes(true) ? true : verdicts.includes(false) ? false : null;
    const city = p["region"] === "Yerevan" ? "Yerevan" : p["district"];
    const dists: [number | null, string | null][] = [];
    for (const a of new Set(addrs.filter(Boolean))) dists.push(await distanceToStreet(p["lat"], p["lng"], a, city));
    const known = dists.filter(([d]) => d !== null) as [number, string | null][];
    known.sort((x, y) => x[0] - y[0] || pyCompare(x[1] ?? "", y[1] ?? ""));
    const [streetDist, streetName] = known.length ? known[0]! : [null, dists.find(([, n]) => n)?.[1] ?? null];
    rows.push({
      street_dist_m: streetDist !== null ? pyRound(streetDist) : null, street_name: streetName, id: p["id"], title: p["title"], address: p["address"] ?? null,
      lat: p["lat"], lng: p["lng"], geo_precision: p["geo_precision"] ?? null, pin_road: rev?.road ?? null, pin_suburb: rev?.suburb ?? null,
      pin_city: rev?.city ?? null, street_match: match, spread_m: p["geo_spread_m"] ?? null,
      location_note: p["location_note"] ?? null, district: p["district"] ?? null, region: p["region"] ?? null,
      sources: p["sources"].filter((s: Project) => s["url"]).map((s: Project) => s["url"]),
    });
    if (i % 50 === 0) console.error(`${i}/${projects.length}`);
  }
  writeText(join(ROOT, "location_audit.json"), pyDumps(rows, { ensureAscii: false, indent: 1 }));
  return 0;
}

if (import.meta.main) process.exitCode = await main();
