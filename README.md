# Pulse

Forecasts how Buffer posts will perform over their first 7 days, with drivers, trend matching and best slots. Buffer access is **read-only**.

`CLAUDE.md` is the build spec. The product spec is the source of truth for behaviour.

## Prerequisites

- Node.js 24+ and pnpm (version pinned in `package.json#packageManager`; enable with `corepack enable`)
- Python 3.12 and [uv](https://docs.astral.sh/uv/)
- Docker

## Local development

```bash
cp .env.example .env                     # then fill in secrets
cp apps/web/.dev.vars.example apps/web/.dev.vars
pnpm install
docker compose up -d                     # Postgres 18 (TimescaleDB + pgvector), Redis
pnpm db:migrate                          # custom SQL (pre) → drizzle → custom SQL (post)
pnpm dev                                 # web :5173, api :3000, Node workers
uv run --directory services/ml python -m pulse_ml.worker
```

Open http://localhost:5173. The Vite dev server runs the Cloudflare Worker (`apps/web/worker`), which forwards `/api/*` to `API_ORIGIN`, so cookies behave as in production.

**Port clashes:** if 5432 or 6379 are taken, set `PG_HOST_PORT` / `REDIS_HOST_PORT` in `.env` (Docker Compose reads it) and update `DATABASE_URL` / `REDIS_URL` to match. Run the web app on another port with `WEB_PORT=5180 pnpm dev`, and set `BETTER_AUTH_URL` to that origin.

## Auth

Better Auth (email and password only; the full name is stored in `user.name`) is mounted at `/api/auth/*` in `apps/api`. Every other `/api/*` route needs a session. Password reset and email verification are out of release 1 because they need an email provider.

To regenerate the auth tables after changing the Better Auth config:

```bash
cd apps/api && npx @better-auth/cli@latest generate --config better-auth.config.ts --output ../../packages/db/src/schema/auth.ts
pnpm db:generate --name <change>
```

## UI

`packages/ui` (`@pulse/ui`) is the design system, ported from MeetPay's:

- `theme.css`: Tailwind v4 tokens (colour, type scale, radii, focus ring) for light, dark and pitch-black themes. The palette is "Violet & Mint" from [webgradients.com/palette](https://webgradients.com/palette): primary `#8b5cf6` (`#7c4ddf` for text and buttons, AA), dark `#0f172a`, surface `#f7fdfb`, accent `#2dd4bf`.
- `recipes.ts`: class recipes (`button()`, `input()`, `field`, `card()`, `badge()`, `alert()`, `pageTitle`, `tabs`, `table`…). Use them in `className`, merged with `cn()` from `apps/web/src/lib/utils.ts` when overriding.

In `apps/web`: Google Sans via Fontsource, Hugeicons (`src/components/icons.tsx`), Sonner toasts styled in `src/components/ui/sonner.tsx` (`toast.success(title, { description })`), the theme switcher in the account menu (`src/lib/theme.ts`), and `AppShell` with a white top bar (a bottom tab bar on phones).

## Checks

```bash
pnpm lint && pnpm typecheck && pnpm test           # Node (tests need docker compose up)
cd services/ml && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest
```

## Layout

| Path              | What                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------ |
| `apps/web`        | React + Vite SPA; `worker/` is the Cloudflare Worker that proxies `/api/*`           |
| `apps/api`        | Hono API on Node (Better Auth, routes, exports)                                      |
| `apps/worker`     | BullMQ workers (Buffer sync, trends, metric snapshots, re-checks)                    |
| `services/ml`     | Python forecasting service (BullMQ `forecast` / `train` queues)                      |
| `packages/db`     | Drizzle schema, migrations, custom SQL in `sql/pre` and `sql/post`                   |
| `packages/shared` | zod schemas, queue names and payloads (mirrored in `services/ml/pulse_ml/queues.py`) |

Node apps run TypeScript directly with Node's built-in type stripping, so there's no build step for the API or workers. Imports use `.ts` extensions.
