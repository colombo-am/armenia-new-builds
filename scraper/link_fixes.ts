/**
 * Hand-checked link corrections, applied to everything the site shows.
 *
 * scraper/link_fixes.json maps a URL that is broken or points at the wrong page to what replaces it:
 *
 *     {"fixes": {"<old url>": {"url": "<replacement>", "why": "…", "checked": "YYYY-MM-DD"},
 *                "<old url>": {"drop": true, "why": "…", "checked": "YYYY-MM-DD"}}}
 *
 * A replacement is used wherever the old URL appears: sources, websites, social links, images,
 * videos, research evidence, connection sources. A dropped URL is removed: from a list its whole entry
 * goes (an image, a source, a news item), from a single field the field is emptied. Every fix records
 * why, so the next audit can tell a curated correction from a new break.
 *
 * A link that is right for one project and wrong for another (a catalogue that attached one account to
 * two complexes, a developer home page cited for each of its projects) takes a per-project map:
 *
 *     "<old url>": {"projects": {"<project id>": "<url>" | null}, "why": "…"}
 *
 * null drops the link from that project; projects not listed get the fix's own "url"/"drop", if any.
 *
 * A link that is right but that no script can confirm (the name is in Armenian, the page is built by
 * JavaScript) is recorded as checked by hand, so the link audit counts it as verified:
 *
 *     "<url>": {"verified": true, "why": "…", "evidence": "<text seen on the page>", "checked": "…"}
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { truthy } from "./textutil.ts";

export const FIXES_FILE = join(dirname(fileURLToPath(import.meta.url)), "link_fixes.json");

export type Fix = Record<string, any>;
export type Fixes = Record<string, Fix>;
/** What changed, like Python's `Counter` keyed "replaced" / "dropped". */
export type Stats = Map<string, number>;

export interface ApplyOptions {
  fixes?: Fixes | null;
  stats?: Stats | null;
}

const bump = (stats: Stats, key: string, by = 1) => stats.set(key, (stats.get(key) ?? 0) + by);
const fixOf = (fixes: Fixes, url: string): Fix => (Object.hasOwn(fixes, url) ? fixes[url]! : {});
const isDict = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

export function load(): Fixes {
  return existsSync(FIXES_FILE) ? (JSON.parse(readFileSync(FIXES_FILE, "utf8")).fixes ?? {}) : {};
}

/**
 * A list entry goes when it is a dropped URL, or a link record (a source, a news item) whose url is
 * one. Only "url" counts: a project also sits in a list, and losing its main link must not drop it.
 */
function dropped(item: unknown, fixes: Fixes): boolean {
  if (typeof item === "string") return truthy(fixOf(fixes, item)["drop"]);
  if (isDict(item)) return typeof item["url"] === "string" && truthy(fixOf(fixes, item["url"])["drop"]);
  return false;
}

/** One value after the fixes: a replaced URL, or the value itself (containers are rewritten in place). */
function fixed(value: unknown, fixes: Fixes, stats: Stats): unknown {
  if (typeof value === "string") {
    const fix = fixOf(fixes, value);
    if (truthy(fix["url"])) {
      bump(stats, "replaced");
      return fix["url"];
    }
  } else if (typeof value === "object" && value !== null) {
    apply(value, { fixes, stats });
  }
  return value;
}

/** Per-project fixes first, then the ones that hold everywhere. */
export function applyToProjects(projects: Record<string, any>[], { fixes = null, stats = null }: ApplyOptions = {}): Record<string, any>[] {
  const allFixes = fixes ?? load();
  const counts = stats ?? new Map<string, number>();
  const scoped: [string, Record<string, any>][] = [];
  for (const [url, fix] of Object.entries(allFixes)) if (truthy(fix["projects"])) scoped.push([url, fix["projects"]]);
  for (const p of projects) {
    const local: Fixes = {};
    for (const [url, per] of scoped) {
      if (Object.hasOwn(per, p["id"])) local[url] = truthy(per[p["id"]]) ? { url: per[p["id"]] } : { drop: true };
    }
    if (Object.keys(local).length) apply(p, { fixes: local, stats: counts });
  }
  return apply(projects, { fixes: allFixes, stats: counts });
}

/** Rewrite `node` (any JSON value) in place with the fixes; returns it. `stats` counts what changed. */
export function apply<T>(node: T, { fixes = null, stats = null }: ApplyOptions = {}): T {
  const allFixes = fixes ?? load();
  const counts = stats ?? new Map<string, number>();
  if (Array.isArray(node)) {
    const kept = node.filter((x) => !dropped(x, allFixes));
    bump(counts, "dropped", node.length - kept.length);
    node.splice(0, node.length, ...kept.map((x) => fixed(x, allFixes, counts)));
  } else if (isDict(node)) {
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (typeof v === "string" && dropped(v, allFixes)) {
        (node as Record<string, unknown>)[k] = null;
        bump(counts, "dropped");
      } else {
        (node as Record<string, unknown>)[k] = fixed(v, allFixes, counts);
      }
    }
  }
  return node;
}
