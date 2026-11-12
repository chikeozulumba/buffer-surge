# Surge build spec for a Claude coding agent

This tab tells a Claude coding agent (e.g. Claude Code) how to build Surge on your machine: what to build, in what order, and how to check each step. Export it as Markdown and save it as `CLAUDE.md` at the repository root. The product spec tab stays the source of truth for behaviour.

## Ground rules for the agent

- **Buffer is read-only.** Call only the read queries in `packages/buffer-client`'s allow-list. Any GraphQL `mutation` must throw, and a test must prove it.
- **Never scrape Google Trends pages.** Use the Trending Now RSS feed and the trend-vendor adapter interface.
- **No secrets in code.** Read them from `.env`; keep `.env.example` current.
- **Ask before** adding a dependency not listed here, changing the schema outside a migration, or calling paid APIs (X, trend vendor, LLMs) outside recorded test fixtures.
- **One milestone at a time.** Finish with typecheck, lint and tests passing, then commit as `M<n>: <summary>`.
- **UI work:** use the Surge design system in `packages/ui` (ported from MeetPay's: tokens in `theme.css`, class recipes in `recipes.ts`). Google Sans (Fontsource), the "Violet & Mint" palette from webgradients.com, Hugeicons, Sonner toasts (`apps/web/src/components/ui/sonner.tsx`), and a white top bar for navigation. Don't add a component library.
- **Code style:** TypeScript strict mode, zod at every boundary, no `any`; Python typed, formatted with ruff.

## Machine prerequisites

- Node.js 24 LTS and pnpm 10
- Python 3.12 and uv
- Docker (local Postgres and Redis)
- Accounts: Cloudflare (Wrangler CLI comes as a dev dependency), Railway (Railway CLI), Anthropic API, OpenRouter (for Jev)

## Repository layout

```text
surge/
├─ apps/
│  ├─ web/            React + Vite SPA on @surge/ui; worker/index.ts forwards /api/* to Railway
│  ├─ api/            Hono API on Node: routes, Better Auth, exports
│  └─ worker/         BullMQ workers: Buffer sync, trend polling, metric snapshots, re-checks
├─ services/
│  └─ ml/             Python: features, LightGBM, SHAP, embeddings, LLM calls, BullMQ worker
├─ packages/
│  ├─ db/             Drizzle schema, migrations (incl. TimescaleDB + pgvector SQL), seed data
│  ├─ shared/         zod schemas, types, queue names and job payloads
│  ├─ ui/             design system: Tailwind v4 tokens (theme.css) and class recipes
│  ├─ buffer-client/  read-only Buffer GraphQL client with a query allow-list
│  └─ sources/        Google Trends RSS, trend-vendor adapter, X API client
├─ docker-compose.yml   timescale/timescaledb-ha:pg18 + redis:7-alpine
├─ turbo.json  pnpm-workspace.yaml  biome.json
└─ CLAUDE.md            this spec
```

## Local development

```bash
pnpm install
docker compose up -d          # Postgres 18 (TimescaleDB + pgvector) on 5432, Redis on 6379
pnpm db:migrate               # drizzle-kit migrate, then custom SQL migrations
pnpm dev                      # turbo: web on :5173, api on :3000, Node workers
uv run --directory services/ml python -m surge_ml.worker
```

In development the Vite dev server (with the Cloudflare plugin) runs the same Worker that forwards `/api/*` to `http://localhost:3000`, so cookies behave as in production.

### Environment variables

| Variable                | Used by         | Notes                                                                                                                       |
| ----------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | api, worker, ml | Postgres connection string                                                                                                  |
| `REDIS_URL`             | api, worker, ml | BullMQ connection                                                                                                           |
| `BETTER_AUTH_SECRET`    | api             | 32+ random characters (`openssl rand -base64 32`)                                                                           |
| `BETTER_AUTH_URL`       | api             | Public web origin, e.g. `https://app.example.com`; `https://localhost:5173` in dev (Buffer requires HTTPS redirects)        |
| `BUFFER_CLIENT_ID`      | api             | Buffer OAuth app client (Settings → API → App Clients), Private type                                                        |
| `BUFFER_CLIENT_SECRET`  | api             | Secret for that client; server-side only                                                                                    |
| `ENCRYPTION_KEY`        | api, worker     | 32-byte key for AES-256-GCM encryption at rest (Buffer OAuth tokens are encrypted by Better Auth with `BETTER_AUTH_SECRET`) |
| `API_ORIGIN`            | web Worker      | Railway API URL the Worker forwards to                                                                                      |
| `ANTHROPIC_API_KEY`     | ml              | Claude Haiku 5.5 (`claude-haiku-5-5`)                                                                                       |
| `OPENROUTER_API_KEY`    | ml              | Jev (`typesafe/jev-1.13`)                                                                                                   |
| `TRENDS_VENDOR_API_KEY` | worker          | Keyword interest by country                                                                                                 |
| `X_BEARER_TOKEN`        | worker          | Release 2 only                                                                                                              |
| `SENTRY_DSN`            | all             | Error tracking                                                                                                              |

## Implementation notes

### Front end (`apps/web`)

1. Vite + React + TypeScript with `@cloudflare/vite-plugin` and `wrangler`. Styling is Tailwind v4 on `@surge/ui` (`@import "@surge/ui/theme.css"` and `@source` the package so recipes generate).
2. Google Sans is self-hosted with `@fontsource-variable/google-sans` and set as `--font-sans` and `--font-display` in `theme.css`. Themes: light, dark and pitch black via `<html data-theme>` (`src/lib/theme.ts`).
3. `wrangler.jsonc`: `main: "worker/index.ts"`, `assets.not_found_handling: "single-page-application"`, `assets.run_worker_first: ["/api/*"]`. The Worker is a tiny Hono app that forwards `/api/*` to `API_ORIGIN`, keeping method, body, headers and cookies.
4. Routes (TanStack Router): `/signup`, `/login`, `/connect`, `/posts`, `/posts/:id`, `/trends`, `/exports`, `/settings`.
5. Sign-in and sign-up are one button, **Sign in with Buffer**: `authClient.signIn.social({ provider: "buffer", callbackURL, errorCallbackURL: "/login" })`. The first sign-in creates the Surge account. `/login?error=…` shows a Sonner toast. No email/password and no other providers.
6. `/posts/:id` shows the 7-day forecast band, drivers, country map, best slots, sensitive-moment flag, and forecast vs actual. Charts use Recharts with the `@surge/ui` colour tokens (primary violet, accent mint); the map uses d3-geo with world-atlas TopoJSON.
7. Auth client: `createAuthClient({ baseURL: window.location.origin })`.

### API (`apps/api`)

1. Hono on `@hono/node-server`. Mount Better Auth with `app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw))`; set `trustedOrigins: [BETTER_AUTH_URL]`.
2. Better Auth config: `drizzleAdapter(db, { provider: "pg" })`, the `genericOAuth` plugin with one provider, `buffer` (`apps/api/src/buffer-oauth.ts`): authorization code + PKCE (S256) against `https://auth.buffer.com/auth` and `/token`, client secret sent in the body, scopes `account:read posts:read offline_access` only (read-only; Buffer serves post results only to a user's personal API key, added in Settings → Integrations, never to app clients), and `getUserInfo` reading the allow-listed `account` query (Buffer has no OpenID Connect). `account.encryptOAuthTokens: true`. The Buffer name is stored in `user.name` (falling back to the email's local part). Callback: `/api/auth/callback/buffer`.
3. A session middleware protects every other `/api/*` route and scopes queries to the signed-in user.
4. Endpoints match the product spec's Internal API table. The Buffer connection is the OAuth grant from sign-in: the encrypted access and refresh tokens live in Better Auth's `account` row (`providerId = "buffer"`). Access tokens last about an hour; refresh tokens are single-use and reusing one revokes the grant, so all refreshes must go through one serialized component (e.g. a per-account lock in the worker).
5. No passwords, so no password reset or email verification flows.

### Database (`packages/db`)

1. Drizzle schema follows the product spec's data model. Generate the Better Auth tables with `npx @better-auth/cli@latest generate` into the Drizzle schema, then `drizzle-kit generate`.
2. A custom SQL migration runs `CREATE EXTENSION IF NOT EXISTS timescaledb;`, `CREATE EXTENSION IF NOT EXISTS vector;` and `SELECT create_hypertable('trend_series', 'ts');`.
3. `post_topics.embedding` is `vector(1024)` (BGE-M3) with an HNSW cosine index.

### Jobs (Redis + BullMQ)

| Queue             | Consumer      | Trigger                                                                                                    |
| ----------------- | ------------- | ---------------------------------------------------------------------------------------------------------- |
| `buffer-sync`     | worker (Node) | Every 15 min per connection: read posts, record `post_changes`, enqueue forecasts for new or changed posts |
| `metric-snapshot` | worker        | Daily per published post, days 0–7                                                                         |
| `trends-rss`      | worker        | Hourly per country (10 countries)                                                                          |
| `trends-keyword`  | worker        | On demand; cached in Redis for 1 h per term and country                                                    |
| `x-trends`        | worker        | Hourly per country (release 2)                                                                             |
| `forecast`        | ml (Python)   | New or changed post; delayed job 30 min before each due time                                               |
| `train`           | ml            | Weekly, Sunday 02:00 UTC                                                                                   |

Queue names and payload schemas live in `packages/shared` and are mirrored in Python as Pydantic models.

### Models (`services/ml`)

1. Dependencies: lightgbm, shap, scikit-learn, pandas, psycopg, bullmq, sentence-transformers (BGE-M3), anthropic, httpx, pydantic.
2. Pipeline per post: topic extraction (Haiku 5.5) → Jev flags (sensitive, trend relevance) → embeddings and trend matching → features → quantile models for days 0–7 (P10, P50, P90) → monotonic sort → SHAP drivers → short explanation (Haiku 5.5) → write `forecasts`.
3. Cold-start rules, release gates and backtest metrics follow the product spec. Store model files on a Railway volume at `/models` and record the version on every forecast.

## Milestones

| #   | Build                                                                                                  | Done when                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| M0  | Monorepo, Docker Compose, CI (lint, typecheck, test)                                                   | `pnpm dev` starts all apps; CI is green                                                                      |
| M1  | Drizzle migrations; Better Auth with Sign in with Buffer (OAuth + PKCE); sign-in UI through the Worker | A user can sign in with Buffer and sign out at https://localhost:5173; migrations apply to an empty database |
| M2  | Buffer token refresh (serialized), `buffer-sync`, posts list                                           | Drafts, scheduled and sent posts appear; the allow-list test rejects any mutation                            |
| M3  | RSS poller, vendor adapter (fake first), Trends page                                                   | Trends refresh hourly and show with an expiry clock                                                          |
| M4  | `metric-snapshot` job                                                                                  | `post_metrics_daily` fills for days 0–7 (fixture-backed in tests)                                            |
| M5  | ML v1: extraction, Jev flags, embeddings, baseline + LightGBM, `forecast` job                          | Every post gets P10/P50/P90 and drivers; the backtest script prints error vs the naive baseline              |
| M6  | Post detail page, best slots, sensitive flag, forecast vs actual, pre-publish re-check                 | Release 1 acceptance criteria in the product spec pass                                                       |
| M7  | CSV/PDF exports; deploy to Railway and Cloudflare                                                      | Production smoke test passes end to end                                                                      |

Release 2 and 3 features (X data, caption variants, competitor benchmark, media kit, boost link) start only after you approve them.

## Testing

- Vitest for unit and integration tests, against the Docker Compose Postgres and Redis.
- Buffer, RSS, vendor and X calls are mocked with recorded fixtures (MSW); no live keys in tests.
- pytest for `services/ml`, including a backtest on a synthetic dataset.
- One Playwright smoke test: sign in with a mocked Buffer OAuth flow, open a forecast.

## Deployment

**Railway** (one project, private networking between services):

| Service    | Source                                                                  | Notes                                                                   |
| ---------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `api`      | `apps/api` Dockerfile                                                   | Only service with a public domain; pre-deploy command `pnpm db:migrate` |
| `worker`   | `apps/worker` Dockerfile                                                | No public domain                                                        |
| `ml`       | `services/ml` Dockerfile                                                | Volume at `/models`; no public domain                                   |
| `postgres` | TimescaleDB template (timescaledb-ha, PostgreSQL 18, includes pgvector) | Persistent volume                                                       |
| `redis`    | Railway Redis                                                           | Private network only                                                    |

Use `*.railway.internal` hostnames for Postgres and Redis, and keep each service's settings in a `railway.json` file.

**Cloudflare Workers** (front end):

```bash
pnpm --filter web build
pnpm --filter web exec wrangler secret put API_ORIGIN
pnpm --filter web exec wrangler deploy
```

Attach a custom domain (e.g. `app.example.com`) and set `BETTER_AUTH_URL` on Railway to that same origin.

## Definition of done for every milestone

- Typecheck, lint and tests pass locally and in CI.
- No Buffer mutation anywhere in the code.
- `.env.example` and the README are updated.
- Changes are committed with the milestone number.
