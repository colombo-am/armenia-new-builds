import { colorFor } from "./util.ts";
import { loadLinkStatus } from "./links.ts";
import type { DeveloperInfo, Meta, Project } from "./types.ts";

const NEUTRAL = "#8a8f98";

/**
 * Load projects.json and attach derived UI fields (color, search text).
 */
export async function loadData(url = "data/projects.json"): Promise<{ meta: Meta; projects: Project[]; developers: DeveloperInfo[] }> {
  const [res] = await Promise.all([fetch(url, { cache: "no-cache" }), loadLinkStatus()]);
  if (!res.ok) throw new Error(`Failed to load ${url}: HTTP ${res.status}`);
  const { meta, projects } = await res.json();
  const valid: Project[] = projects.filter((p: Project) => Number.isFinite(p.lat) && Number.isFinite(p.lng));

  const counts = new Map<string, Omit<DeveloperInfo, "color"> & { color?: string }>();
  for (const p of valid) {
    const g = p.developer_group || "Unknown developer";
    const c = counts.get(g) || { name: g, count: 0, inferred: !!p.developer_inferred };
    c.count += 1;
    c.inferred = c.inferred && !!p.developer_inferred;
    counts.set(g, c);
  }
  const developers = [...counts.values()].sort(
    (a, b) => (Number(a.inferred) - Number(b.inferred)) || (b.count - a.count) || a.name.localeCompare(b.name),
  );
  developers.forEach((d, i) => { d.color = d.name === "Unknown developer" ? NEUTRAL : colorFor(i); });
  const colorOf = new Map(developers.map((d) => [d.name, d.color]));

  for (const p of valid) {
    p.developer_group ||= "Unknown developer";
    p.color = colorOf.get(p.developer_group)!;
    p._search = [p.title, p.title_am, p.title_ru, p.developer, p.developer_group, p.district, p.region, p.address]
      .filter(Boolean).join(" ").toLowerCase();
  }
  return { meta, projects: valid, developers: developers as DeveloperInfo[] };
}
