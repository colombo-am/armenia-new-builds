/**
 * pm2 processes for armenia-new-builds.
 *
 *   npm install
 *   pm2 start ecosystem.config.cjs --only armenia-new-builds-web,armenia-new-builds-build   # site on http://localhost:5190 (the port the Maps key allows)
 *   pm2 start ecosystem.config.cjs --only armenia-new-builds-pipeline-build                 # rebuild the dataset now
 *   pm2 start ecosystem.config.cjs --only armenia-new-builds-pipeline-status                # dataset health
 *
 * Entry points are launched as `node <file>.ts` (interpreter "none") because `import.meta.main` is
 * false when pm2's own container script is the main module.
 * The web build needs web/config.js (see web/config.example.js) for the map to load.
 * The pipeline entries run once and never restart or run on a schedule: the monthly refresh
 * runs in GitHub Actions (.github/workflows/refresh.yml). Crawls are slow and polite, so they
 * are not listed; run them with `node scraper/pipeline.ts crawl --only ...` (see COMMANDS.md).
 */
module.exports = {
  apps: [
    {
      name: "armenia-new-builds-web",
      script: "node",
      args: "serve.ts 5190",
      interpreter: "none",
    },
    {
      name: "armenia-new-builds-build",
      script: "node_modules/typescript/bin/tsc",
      args: "-p web --watch --preserveWatchOutput",
      interpreter: "node",
    },
    {
      name: "armenia-new-builds-pipeline-build",
      script: "node",
      args: "scraper/pipeline.ts build",
      interpreter: "none",
      autorestart: false,
      time: true,
    },
    {
      name: "armenia-new-builds-pipeline-status",
      script: "node",
      args: "scraper/pipeline.ts status",
      interpreter: "none",
      autorestart: false,
      time: true,
    },
  ],
};
