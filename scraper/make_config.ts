/** Write web/config.js (git-ignored) from .env so the browser app gets the Google Maps key without committing it. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pyDumps } from "./pycompat.ts";

const ROOT = dirname(import.meta.dirname);

/** Parse `KEY=value` lines of a dotenv file; comments are skipped and one pair of quotes is stripped. */
export function readEnv(path: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith("#")) env[m[1]!] = m[2]!.trim().replace(/^"+|"+$/g, "").replace(/^'+|'+$/g, "");
  }
  return env;
}

export function main(): number {
  const envFile = join(ROOT, ".env");
  if (!existsSync(envFile)) {
    console.error(".env not found");
    return 1;
  }
  const env = readEnv(envFile);
  const key = env.GOOGLE_MAP_API_KEY;
  if (!key) {
    console.error("GOOGLE_MAP_API_KEY missing in .env");
    return 1;
  }
  const config = { googleMapsApiKey: key, googleMapId: env.GOOGLE_MAP_ID || "DEMO_MAP_ID" };
  writeFileSync(join(ROOT, "web", "config.js"), `window.APP_CONFIG = ${pyDumps(config)};\n`, "utf8");
  console.error("wrote web/config.js");
  return 0;
}

if (import.meta.main) process.exitCode = main();
