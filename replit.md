# Telegram Automation Pipeline Dashboard

A web dashboard and backend that automates a Telegram data pipeline: monitors a source channel for 16-digit strings, sends them to a generator bot with `/gen`, captures multi-line responses, accumulates 400 lines, and sends the batch as a `.txt` file to a destination bot.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080)
- `pnpm --filter @workspace/dashboard run dev` — run the frontend dashboard (port 23183)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)

## Required env vars
- `DATABASE_URL` — Postgres connection string (auto-provisioned)
- `TELEGRAM_API_ID` — Numeric API ID from https://my.telegram.org/apps
- `TELEGRAM_API_HASH` — API Hash string from https://my.telegram.org/apps

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)
- Telegram: GramJS (`telegram` npm package) — MTProto user-account login

## Where things live

- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for all API contracts)
- `lib/db/src/schema/` — Drizzle DB schema (telegramSession, pipelineConfig, batch, activityLog)
- `artifacts/api-server/src/lib/pipelineService.ts` — core pipeline logic (GramJS, channel monitoring, batch accumulation)
- `artifacts/api-server/src/routes/auth.ts` — Telegram auth routes
- `artifacts/api-server/src/routes/pipeline.ts` — pipeline control + config + batches + activity routes
- `artifacts/dashboard/src/pages/` — React pages (login, dashboard, batches, settings)

## Architecture decisions

- GramJS (`telegram` npm) used for MTProto user-account access — allows listening to channels and sending messages as the user, not a bot
- Pipeline state held in-memory (running flag, lineCount, currentBatchId) for speed; DB stores the durable records
- Batch file is sent directly via Telegram sendFile; no external object storage needed
- All API contracts defined in OpenAPI spec first, then generated TypeScript hooks and Zod schemas via Orval
- `bufferutil` and `utf-8-validate` are native addons required by GramJS's WebSocket layer — they're listed as external in esbuild and installed separately

## Product

- Login screen: enter phone number → receive OTP via Telegram → verify → dashboard unlocked
- Dashboard: live pipeline status, progress toward 400-line goal, activity feed with color-coded entry types, start/stop/clear controls (auto-refreshes every 3 seconds)
- Batches page: history of all completed batches with download links
- Settings page: configure source channel, generator bot, destination bot, batch size

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- TELEGRAM_API_ID and TELEGRAM_API_HASH are required to start the pipeline. Get them from https://my.telegram.org/apps
- GramJS needs `bufferutil` and `utf-8-validate` native addons compiled — run `pnpm rebuild bufferutil utf-8-validate` if they fail
- The pipeline state (lineCount, running status) resets if the API server restarts — the DB holds the durable batch/line records but the in-memory counters reset to 0
- When pipeline restarts after a server restart, use `clearBuffer` to reset if needed

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
