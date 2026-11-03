# Pulse

Forecasts how Buffer posts will perform over their first 7 days, with drivers, trend matching and best slots. Buffer access is **read-only**.

`CLAUDE.md` is the build spec. The product spec is the source of truth for behaviour.

## Prerequisites

- Node.js 24+ and pnpm (version pinned in `package.json#packageManager`; enable with `corepack enable`)
- Python 3.12 and [uv](https://docs.astral.sh/uv/)
- Docker

## Local development

```bash
cp .env.example .env                     # then fill in secrets (incl. BUFFER_CLIENT_ID/SECRET)
pnpm --filter @pulse/web certs           # self-signed https://localhost cert
cp apps/web/.dev.vars.example apps/web/.dev.vars
pnpm install
docker compose up -d                     # Postgres 18 (TimescaleDB + pgvector), Redis
pnpm db:migrate                          # custom SQL (pre) → drizzle → custom SQL (post)
pnpm dev                                 # web :5173, api :3000, Node workers
uv run --directory services/ml python -m pulse_ml.worker
```

Open https://localhost:5173 (after `pnpm --filter @pulse/web certs`). The Vite dev server runs the Cloudflare Worker (`apps/web/worker`), which forwards `/api/*` to `API_ORIGIN`, so cookies behave as in production.

**Port clashes:** if 5432 or 6379 are taken, set `PG_HOST_PORT` / `REDIS_HOST_PORT` in `.env` (Docker Compose reads it) and update `DATABASE_URL` / `REDIS_URL` to match. Run the web app on another port with `WEB_PORT=5180 pnpm dev`, and set `BETTER_AUTH_URL` to that origin (and register its callback URI in Buffer).

## Auth: Sign in with Buffer

Pulse has no passwords. Users sign in with their Buffer account through OAuth 2.0 (authorization code + PKCE). Better Auth's `genericOAuth` plugin drives the flow, and the provider is defined in `apps/api/src/buffer-oauth.ts`. The first sign-in creates the Pulse user. The grant is read-only (`account:read posts:read offline_access`), and its tokens are stored encrypted in the `account` table. The same grant is what `buffer-sync` reads posts with.

**One-time setup**

1. In Buffer, open **Settings → API → App Clients → New Client**. Choose **Private**, select the scopes `account:read`, `posts:read` and `offline_access`, and add the redirect URI `https://localhost:5173/api/auth/callback/buffer` (and your production origin's equivalent).
2. Put the client ID and secret in `.env` as `BUFFER_CLIENT_ID` and `BUFFER_CLIENT_SECRET`.
3. Buffer only redirects to HTTPS, even on localhost. Run `pnpm --filter @pulse/web certs` once to create a self-signed certificate. Vite then serves https://localhost:5173. Accept the browser warning, or trust `apps/web/.certs/cert.pem` in Keychain Access.

Tests never call Buffer: `apps/api/src/fixtures/buffer.ts` serves the token endpoint and the `account` query through MSW.

`packages/buffer-client` is the only way to talk to Buffer's GraphQL API. It sends allow-listed read queries only, and any mutation throws.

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
