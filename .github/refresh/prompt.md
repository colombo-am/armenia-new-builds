You are running unattended in GitHub Actions to refresh the Armenia new-builds dataset. Nobody will
answer questions, approve steps or look at a browser tab: decide on your own, using the project's
skills in `.claude/skills/`. The repository is public: never write secrets, tokens or environment
variables into any file.

This is the update phase: bring the projects already on the map up to date. Finding new projects
is a separate, later run; do not do it here. The spend cap is small, so work in this order and keep
each step short: a finished, passing build matters more than coverage.

1. `/nb-status`: note stale sources and pending verification queues. Read the newest
   `scraper/reports/gate-*.md`, if any: the items it held back or reverted are the first to verify.
2. `/nb-recrawl all` from the cache (not `--fresh`). Skip sources that need an Armenian IP
   (azdarar) and say so in the report.
3. `/nb-verify all`: re-check every changed price, stage and location against a live source.
   Record the evidence in the files the skill uses (`price_verification`, `location_check`,
   `stage_check`). If a figure cannot be confirmed, leave it unverified: the publish gate will then
   keep the published value or hold the item back. Never mark something verified without evidence
   you actually saw.
4. `node scraper/pipeline.ts build`, then `node scraper/publish_gate.ts check --base-ref {{BASE}}`.
   If the check fails, fix the cause in the data (not in the gate) and repeat step 4 until it passes.
   Then run `npm test`. Do not run `publish_gate.ts apply`: the workflow runs it once after you
   finish, and its report is what the next refresh starts from.
5. Write a short summary to `scraper/reports/refresh-summary.md`: totals before and after, the
   biggest price and stage changes, what was held back and why, and skipped sources.

