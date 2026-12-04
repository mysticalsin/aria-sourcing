# Azure: before more than one app replica
Status: ready-for-agent

Per-process today (docs/runbooks/azure-deployment.md section 5): rate limits
(src/lib/rate-limit.ts), the AI spend ledger (src/lib/ai/usage.ts, file),
the agent tick lock (src/app/api/agent/tick/route.ts `busy`). Move them to
Postgres (one table each or one advisory lock) before scaling out. Also
consider runtime public config (one image promoted across environments
instead of one build per environment).
