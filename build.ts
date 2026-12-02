/**
 * Build the static site into dist/ for S3 + CloudFront (or any static host).
 *
 * Compiles the web TypeScript (web/src -> web/js), copies web/ (plain ES modules, no bundler), writes
 * config.js from the environment or .env, optionally includes the SQLite database, and records the build
 * in dist/version.json.
 *
 * Usage:
 *   GOOGLE_MAP_API_KEY=... node build.ts [--out dist] [--no-db]
 *
 * The key is read from the environment first, then from .env, so CI can inject it as a secret.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { clock, pyDumps } from "./scraper/pycompat.ts";
import * as seo from "./seo.ts";

export const ROOT = import.meta.dirname;
export const WEB = join(ROOT, "web");
export const DB = join(ROOT, "db");
const SKIP = new Set([
  "config.js", // generated per environment, never copied
  "config.example.js",
  "data/karucapatoxic.json", // raw scraper output, not read by the pages
  "src", // TypeScript sources, compiled into js/
  "tsconfig.json",
]);
const SKIP_SUFFIXES = [".map", ".test.js"];

/** Parse `KEY=value` lines of a dotenv file; comments are skipped and one pair of quotes is stripped. */
export function readEnv(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const env: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith("#")) env[m[1]!] = m[2]!.trim().replace(/^"+|"+$/g, "").replace(/^'+|'+$/g, "");
  }
  return env;
}

export function mapsConfig(): { googleMapsApiKey: string; googleMapId: string } {
  const fromProcess = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v));
  const env: Record<string, string | undefined> = { ...readEnv(join(ROOT, ".env")), ...fromProcess };
  const key = env.GOOGLE_MAP_API_KEY;
  if (!key) throw new Error("GOOGLE_MAP_API_KEY is not set (environment or .env) — the map cannot load without it");
  return { googleMapsApiKey: key, googleMapId: env.GOOGLE_MAP_ID || "DEMO_MAP_ID" };
}

/** Compile web/src into web/js with the project's TypeScript; skipped while the web sources are not TypeScript. */
export function compileWeb(): boolean {
  if (!existsSync(join(WEB, "src")) || !existsSync(join(WEB, "tsconfig.json"))) return false;
  const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
  const r = spawnSync(process.execPath, [tsc, "-p", "web"], { cwd: ROOT, stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`web TypeScript compile failed (tsc exit ${r.status ?? r.signal})`);
  return true;
}

/** Whether a web/ file (path relative to web/, "/"-separated) stays out of dist/. */
export function skipped(rel: string): boolean {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  return rel === "src" || rel.startsWith("src/") || SKIP.has(rel) || SKIP.has(name) || name === ".DS_Store" ||
    SKIP_SUFFIXES.some((s) => name.endsWith(s));
}

export function copyWeb(out: string, web: string = WEB): number {
  let files = 0;
  for (const entry of readdirSync(web, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const src = join(entry.parentPath, entry.name);
    const rel = relative(web, src).split(sep).join("/");
    if (skipped(rel)) continue;
    const dest = join(out, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    const st = statSync(src);
    utimesSync(dest, st.atime, st.mtime);
    files++;
  }
  return files;
}

export function copyDb(out: string): number {
  let files = 0;
  for (const name of ["armenia-new-builds.sqlite", "db.md"]) {
    const src = join(DB, name);
    if (existsSync(src)) {
      mkdirSync(join(out, "db"), { recursive: true });
      copyFileSync(src, join(out, "db", name));
      utimesSync(join(out, "db", name), statSync(src).atime, statSync(src).mtime);
      files++;
    }
  }
  return files;
}

export function gitCommit(): string | null {
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

export interface VersionInfo {
  built: string;
  commit: string | null;
  data_generated: string | null;
  projects: number | null;
}

export function writeVersion(out: string): VersionInfo {
  const dataset = JSON.parse(readFileSync(join(WEB, "data", "projects.json"), "utf8")).meta;
  const info: VersionInfo = {
    built: clock.now().toISOString().slice(0, 19) + "Z",
    commit: gitCommit(),
    data_generated: dataset.generated ?? null,
    projects: dataset.count ?? null,
  };
  writeFileSync(join(out, "version.json"), pyDumps(info, { indent: 2 }) + "\n", "utf8");
  return info;
}

/**
 * Add the search and LLM files: head tags and a no-JS summary in the two pages, per-project pages, the
 * project list, sitemap.xml, llms.txt and llms-full.txt. The site URL comes from `SITE_URL` (default
 * the GitHub Pages address). Returns the number of files written.
 */
export function writeSeo(out: string, site: string = seo.siteUrl(process.env.SITE_URL)): number {
  const { meta, projects } = JSON.parse(readFileSync(join(WEB, "data", "projects.json"), "utf8")) as { meta: seo.Meta; projects: seo.Project[] };
  const dict = (lang: string) => JSON.parse(readFileSync(join(WEB, "i18n", `${lang}.json`), "utf8")).stage as Record<string, string>;
  const stages: seo.StageLabels = { en: dict("en"), hy: dict("am") };
  for (const page of ["index.html", "analytics.html"]) {
    const path = join(out, page);
    const body = page === "index.html" ? seo.noscriptSummary(meta) : "";
    writeFileSync(path, seo.injectSeo(readFileSync(path, "utf8"), seo.headTags(page, meta, site), body), "utf8");
  }
  const files = seo.seoFiles(projects, meta, stages, site);
  for (const f of files) {
    mkdirSync(dirname(join(out, f.path)), { recursive: true });
    writeFileSync(join(out, f.path), f.content, "utf8");
  }
  return files.length;
}

function dirSize(dir: string): number {
  let size = 0;
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) size += statSync(join(e.parentPath, e.name)).size;
  }
  return size;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { out: { type: "string" }, "no-db": { type: "boolean" } } }));
  } catch (e) {
    process.stderr.write(`usage: build.ts [--out DIR] [--no-db]\nerror: ${(e as Error).message}\n`);
    return 2;
  }
  try {
    compileWeb();
    const config = mapsConfig();
    const out = values.out ?? join(ROOT, "dist");
    if (existsSync(out)) rmSync(out, { recursive: true });
    mkdirSync(out, { recursive: true });

    let files = copyWeb(out);
    writeFileSync(join(out, "config.js"), `window.APP_CONFIG = ${pyDumps(config)};\n`, "utf8");
    files += 1;
    if (!values["no-db"]) files += copyDb(out);
    files += writeSeo(out);
    const info = writeVersion(out);

    console.log(`${out} — ${files} files, ${(dirSize(out) / 1e6).toFixed(1)} MB`);
    console.log(`  data ${info.data_generated} · ${info.projects} projects · commit ${info.commit || "n/a"}`);
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main();
