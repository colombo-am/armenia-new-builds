You are running unattended in GitHub Actions to refresh the Armenia new-builds dataset. Nobody will
answer questions, approve steps or look at a browser tab: decide on your own, using the project's
skills in `.claude/skills/`. The repository is public: never write secrets, tokens or environment
variables into any file.

This is the discovery phase. The update phase has already refreshed and verified the existing
projects, and its build passes; keep it that way. Look for projects and developers the map is
missing, within the budget that is left. If the budget runs out before you finish, everything this
phase changed is discarded and the update is published on its own, so finish one source at a time.

1. `/nb-discover-sources`: look for projects and developers the map is missing (new aggregators,
   bank and agency catalogs, developer sites, regional listings), starting with the leads in
   LEARNINGS.
2. `/nb-verify` the new projects only: location and price against a live source, with the evidence
   recorded as the skill describes. Never mark something verified without evidence you actually saw.
3. `/nb-reputation` for new developers only, then `/nb-connections`.
4. `node scraper/pipeline.ts build`, then `node scraper/publish_gate.ts check --base-ref {{BASE}}`.
   If the check fails, fix the cause in the data (not in the gate) and repeat step 4 until it passes.
   Then run `npm test`. Do not run `publish_gate.ts apply`.
5. Add the new projects and developers to `scraper/reports/refresh-summary.md`, keeping what the
   update phase wrote.

