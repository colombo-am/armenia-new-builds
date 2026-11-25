# Data commands

Project skills live in `.claude/skills/` (use them as slash commands when Claude Code runs in this folder, or in the parent folder where they show up scoped as `armenia-new-builds:nb-…`).

| Command | What it does |
|---|---|
| `/nb-status` | Dataset health: counts, stages, price confidence, grades, stale sources, pending queues, last diff |
| `/nb-recrawl [all\|karucapatoxic\|extra\|catalogs\|devsites\|enrich] [--fresh]` | Re-crawl existing sources, rebuild, write a change report |
| `/nb-discover-sources [region\|type\|missed URL]` | Find and evaluate new sources/developers, add scrapers and registry entries |
| `/nb-verify [prices\|locations\|stages\|all]` | Re-check flagged numbers on live sources with parallel agents and apply results |
| `/nb-reputation [all-unresearched\|developer…]` | Legal entities, datalex court cases, registry and news → developer A–E ratings |
| `/nb-connections [crawl\|build\|<developer>]` | Registry companies, owners, shared addresses and bankruptcies → the connections graph |
| `/nb-refresh [--quick]` | Runs the above in order and reports before/after |

Self-improvement: every skill appends to its `LEARNINGS.md` and updates its own `SKILL.md`, prompt templates, `scraper/sources.json` or scraper code when a lesson is durable (see `.claude/skills/SELF_IMPROVEMENT.md`), then commits.

Underlying CLI (usable without Claude; Node 24, run `npm install` once; `npm run check` runs the tests):
```
node scraper/pipeline.ts status
node scraper/pipeline.ts crawl --only karucapatoxic,extra,catalogs,enrich [--fresh]
node scraper/pipeline.ts build          # rebuild + history snapshot + db/armenia-new-builds.sqlite + scraper/reports/diff-*.md
node scraper/history.ts backfill        # rebuild web/data/history.json from the git history of projects.json
node scraper/pipeline.ts audit all      # verification queues in scraper/reports/
node scraper/audit_links.ts             # open every link the pages show → web/data/link_status.json (marks in the UI)
node scraper/audit_links_browser.ts  # re-open the unsettled ones in headless Chrome (npm install --no-save playwright first)
node scraper/export_db.ts               # rebuild db/armenia-new-builds.sqlite alone (build already does it)
node scraper/connections.ts crawl      # registry owners + bankruptcies → web/data/connections.json
node scraper/eregister.ts crawl        # official register: current names, status, owner declarations → scraper/eregister.json
node scraper/azdarar.ts verify         # official bankruptcy notices (needs an Armenian IP)
```
Key data files: `scraper/sources.json` (source registry), `scraper/developers_master.json`, `scraper/*_verified_*.json` (manual checks), `scraper/developer_reputation_*.json`, `scraper/merge_overrides.json`, `scraper/geo_overrides.json`, `scraper/link_fixes.json` (hand-checked link corrections), `scraper/connections_raw.json` + `scraper/eregister.json` + `scraper/connections_manual.json` + `scraper/family_ties.json` +
`scraper/azdarar_notices.json` (ownership graph). The agent helper scripts from the initial research (`scraper/agent_work/`) were removed; git history keeps them.
