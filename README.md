# forecast

The product is called **forecast** (logo in `apps/web/public/logo-{light,dark}.png`, mark in `mark.png`). The codebase keeps its original working name, Surge (`@surge/*` packages).

Forecasts how Buffer posts will perform over their first 7 days, with drivers, trend matching and best slots. Buffer access is **read-only**.

`CLAUDE.md` is the build spec. The product spec is the source of truth for behaviour.

## Prerequisites

- Node.js 24+ and pnpm (version pinned in `package.json#packageManager`; enable with `corepack enable`)
- Python 3.12 and [uv](https://docs.astral.sh/uv/)
- Docker

## Local development

```bash
cp .env.example .env                     # then fill in secrets (incl. BUFFER_CLIENT_ID/SECRET)
pnpm --filter @surge/web certs           # self-signed https://localhost cert
cp apps/web/.dev.vars.example apps/web/.dev.vars
pnpm install
docker compose up -d                     # Postgres 18 (TimescaleDB + pgvector), Redis
pnpm db:migrate                          # custom SQL (pre) → drizzle → custom SQL (post)
pnpm dev                                 # web :5173, api :3000, Node workers
uv run --directory services/ml python -m surge_ml.worker   # offline LLM rules unless SURGE_LLM_MODE=live
```

Open https://localhost:5173 (after `pnpm --filter @surge/web certs`). The Vite dev server runs the Cloudflare Worker (`apps/web/worker`), which forwards `/api/*` to `API_ORIGIN`, so cookies behave as in production.

**Port clashes:** if 5432 or 6379 are taken, set `PG_HOST_PORT` / `REDIS_HOST_PORT` in `.env` (Docker Compose reads it) and update `DATABASE_URL` / `REDIS_URL` to match. Run the web app on another port with `WEB_PORT=5180 pnpm dev`, and set `BETTER_AUTH_URL` to that origin (and register its callback URI in Buffer).

## Auth: Sign in with Buffer

Surge has no passwords. Users sign in with their Buffer account through OAuth 2.0 (authorization code + PKCE). Better Auth's `genericOAuth` plugin drives the flow, and the provider is defined in `apps/api/src/buffer-oauth.ts`. The first sign-in creates the Surge user. The grant is read-only (`account:read posts:read offline_access`), and its tokens are stored encrypted in the `account` table. The same grant is what `buffer-sync` reads posts with.

**One-time setup**

1. In Buffer, open **Settings → API → App Clients → New Client**. Choose **Private**, select the scopes `account:read`, `posts:read` and `offline_access`, and add the redirect URI `https://localhost:5173/api/auth/callback/buffer` (and your production origin's equivalent).

   **Post results need a personal API key.** Buffer serves post metrics only to personal API keys, never to app clients ([Post Metrics guide](https://developers.buffer.com/guides/post-metrics.html)), so `BUFFER_INSIGHTS_SCOPE` stays `off`. Users add their own key in **Settings → Integrations** (`/settings/integrations#api-key`; a dismissible notice links there). The api checks it belongs to the signed-in Buffer account and can read results, then stores it encrypted (`buffer_api_keys`, `BETTER_AUTH_SECRET`). The worker reads results with it and everything else with the sign-in grant; if Buffer turns the key down, it stops using it and the notice asks for a new one.
2. Put the client ID and secret in `.env` as `BUFFER_CLIENT_ID` and `BUFFER_CLIENT_SECRET`.
3. Buffer only redirects to HTTPS, even on localhost. Run `pnpm --filter @surge/web certs` once to create a self-signed certificate. Vite then serves https://localhost:5173. Accept the browser warning, or trust `apps/web/.certs/cert.pem` in Keychain Access.

Tests never call Buffer: `apps/api/src/fixtures/buffer.ts` serves the token endpoint and the `account` query through MSW.

**Deleting an account:** Settings → Delete account (the user types "delete my account"). `DELETE /api/account` revokes any Google grant, deletes the `user` row, and every table holding the user's data goes with it (`ON DELETE CASCADE`); then the session cookies are cleared. Worker schedules follow the database and drop the user's at their next reconcile; benchmarks lose the user's results at the nightly rebuild. Nothing is sent to Buffer. Any new table holding user data must reference `user.id` (directly or through a parent) with `onDelete: "cascade"`, or account deletion leaves it behind.

`packages/buffer-client` is the only way to talk to Buffer's GraphQL API. It sends allow-listed read queries only, and any mutation throws.

## Buffer sync (`buffer-sync`)

The worker (`apps/worker`) mirrors each user's Buffer channels and posts into Postgres: every 15 minutes while a post is due or just sent, hourly otherwise, and straight away after a first sign-in.

- **Scheduling:** every minute the worker reconciles one BullMQ job scheduler per Buffer connection (`buffer-sync-<accountId>`, ticking every 15 min; see the cadence rules below), removes schedulers for deleted connections, and queues a first sync for connections that have never synced.
- **Reading:** `organizations` → `channels` → `posts` (newest first, 50 per page, at most 20 pages per organization), all allow-listed read queries in `packages/buffer-client/src/queries.ts`. Every page is read before anything is written.
- **Writing:** posts are upserted per user. Each difference from the stored copy becomes a `post_changes` row (`created`, `updated` with the changed fields before and after, or `deleted` when a post no longer appears in Buffer). If the read stopped at the page cap, only posts inside the window it covered can be marked deleted.
- **Forecasts:** new or changed drafts and scheduled posts, and posts sent in the last 7 days, get a `forecast` job (`reason: new | changed`). The job id includes the hash of the forecast inputs (text, channel, due time, attachments), so re-reading an unchanged post queues nothing. `posts.forecast_queued_hash` records what was queued, so a failed enqueue is retried on the next sync.
- **One sync at a time:** a Postgres advisory lock per connection.
- **Errors:** a 401 refreshes the token and retries once. A 429 delays the job by Buffer's `Retry-After` plus jitter without using up a retry, up to the caps in "Buffer API budget and sync cadence". A revoked grant sets `buffer_sync_state.status = reauth_required` and stops the sync until the user signs in again; `/posts` then shows a "Reconnect Buffer" banner.

**Token refresh.** Buffer access tokens last about an hour, and refresh tokens are single-use (reusing one revokes the grant). Only `apps/worker/src/buffer-tokens.ts` refreshes them. It takes `SELECT … FOR UPDATE` on the `account` row and re-reads it under the lock, so concurrent workers never send the same refresh token twice. The new pair is written back encrypted the same way Better Auth stores it, so the worker needs `BETTER_AUTH_SECRET`, `BUFFER_CLIENT_ID` and `BUFFER_CLIENT_SECRET`.

**Tables** (`packages/db/src/schema/buffer.ts`): `buffer_channels`, `posts`, `post_changes`, `buffer_sync_state`. Buffer's post status is stored verbatim (`draft`, `needs_approval`, `scheduled`, `sending`, `sent`, `error`). `@surge/shared` groups statuses into the Drafts, Scheduled, Sent and Failed tabs.

**API** (session-scoped): `GET /api/posts?status=&channelId=&cursor=&limit=` (keyset-paginated, with counts per tab), `GET /api/posts/:id` (with change history), `GET /api/channels`, `GET /api/sync-status`.

Tests mock Buffer with MSW (`apps/worker/src/fixtures/buffer.ts`), including single-use refresh tokens. `packages/buffer-client/src/read-only.test.ts` proves that a mutation is refused before any request is sent, and that no source file in the repo contains a GraphQL mutation.

## Metric snapshots (`metric-snapshot`)

`post_metrics_daily` holds each sent post's metrics at the end of each of its first 8 days. Day `d` is captured at `sent_at + (d + 1) × 24 h`, so day 0 is the first 24 hours. There's one row per metric (`impressions`, `likes`, …, as Buffer names them), with cumulative values.

- **Reading:** during each `buffer-sync`, if an organization has posts sent in the last 8 days, one extra allow-listed read (`SentPostMetrics`: sent posts, most recently due first, stopping at the 8-day cutoff) refreshes `posts.metrics`, `metrics_updated_at` (Buffer's) and `metrics_synced_at` (Surge's). This read is best-effort: if it fails, the post sync still finishes.
- **Scheduling:** when the sync sees a post sent inside the window, it adds one delayed `metric-snapshot` job per remaining day (`{postId, day}`), then records `posts.snapshots_scheduled_for = sent_at`. A day whose capture time passed more than an hour ago is skipped rather than recorded late. Job ids include `sent_at`, so a re-sent post gets a fresh set.
- **Snapshot:** the job copies the post's latest metrics into `post_metrics_daily` (upsert, so re-running a day overwrites it). It makes no Buffer call. `synced_at` and `buffer_updated_at` on each row say how fresh the numbers were, so the models can drop stale ones.
- **Older posts (backfill):** once a day per connection (`buffer_sync_state.metrics_backfilled_at`), the sync reads up to 4 pages (200 posts) of `SentPostMetrics` per organization, back 180 days, and stores each post's latest totals in `posts.metrics`. The sync result logs `metricsBackfill: {read, withMetrics}`. The ML worker treats a post's latest total as its day-7 result once it's over 8 days old (with the typical curve's shape for days 0–6), for channel history, training and the accuracy page, so a channel gets its own baseline without waiting for new posts to finish a week. It costs at most 4 extra Buffer reads per organization a day.

## Trends (`trends-rss`, `trends-keyword`)

- **Source:** Google Trends' Trending Now RSS feed only (`https://trends.google.com/trending/rss?geo=XX`), parsed by `packages/sources/src/google-trends-rss.ts`. Surge never scrapes Trends pages.
- **Countries:** 10, listed in `packages/shared/src/trends.ts` (`TREND_COUNTRIES`): US, GB, CA, AU, IN, NG, ZA, DE, FR, BR.
- **Polling:** the worker keeps one hourly job scheduler per country (`trends-rss-XX`), plus an immediate poll for any country whose last good poll is over an hour old. Feeds are fetched one at a time.
- **Expiry clock:** each trend has `expires_at = last_seen_at + 2 h`. It stays live while Google lists it (each poll pushes the expiry out), and runs out two hours after it drops off, so one missed poll is tolerated. A term that comes back after expiring starts a new run with fresh clocks.
- **Series:** each poll writes the trend's approximate traffic to `trend_series`, a TimescaleDB hypertable on `ts` (`packages/db/sql/post`). Keyword interest from the vendor goes there too (`source = vendor:<name>`).
- **Keyword interest:** `GET /api/trends/keyword?term=&country=` serves the Redis cache (24 h per term and country), or queues a `trends-keyword` job and returns `202 {status: "pending"}`. The vendor sits behind the `TrendVendor` interface in `packages/sources`: [DataForSEO's Google Trends API](https://docs.dataforseo.com/v3/keywords_data/google_trends/explore/live/) when `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` are set on the worker (billed per request, so usage is kept minimal: one request per term, country and day, one at a time, no retries, and at most `DATAFORSEO_DAILY_LIMIT` requests a day across all users, default 50; past the cap the post page says search figures aren't available until midnight UTC), otherwise a fake with deterministic sample data (`sample: true`, no network calls). The DataForSEO fixture is shaped from its API reference; there was no login to record a live response.
- **API:** `GET /api/trends?country=XX` returns the live trends, biggest first, with `refreshedAt`, `nextRefreshAt` and `stale` (the last poll failed, or the list is over 2 h old).
- **Web:** `/trends` defaults to the browser's country if it's in the list (else US). Each trend has a live expiry ring, expired ones drop off the list, and the page reloads after each hourly refresh.

Tests use a feed recorded on 2026-11-03 (`packages/sources/src/fixtures/trending-now-us.xml`), served by MSW.

### Attention trends (`social-trends`)

Free signals of what people are reading and posting, stored beside Google's and X's in `trends` (and `trend_series`), each under its own `source`. They show on the Trends page, in Compare and in the per-country analysis. Forecast features and alerts still use only Google Trends and X, which the models were trained on (`SOCIAL_SOURCES` in `services/ml/surge_ml/data.py`).

| Source      | API (`packages/sources/src/…`)                                                                                      | Countries                                                                                        | Poll / live for              | Volume          |
| ----------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------- | --------------- |
| `wikipedia` | Wikimedia `pageviews/top-per-country` (`social-trends.ts`), keyless, with an identifying User-Agent                 | every Trends-page and targeted country; articles in the country's languages, without front pages | 6 h / 30 h (published daily) | reads yesterday |
| `mastodon`  | `/api/v1/trends/tags` on one large server per country (`MASTODON_SERVERS`), keyless                                 | US, GB, CA, AU, DE, FR, BR                                                                       | 2 h / 4 h                    | posts today     |
| `youtube`   | YouTube Data API `videos?chart=mostPopular` (`youtube-trending.ts`), `YOUTUBE_API_KEY` (free quota, ~1 unit a poll) | every Trends-page and targeted country                                                           | 3 h / 6 h                    | views           |

Bluesky's trending topics and Hacker News' front page have adapters (`fetchBlueskyTrending`, `fetchHackerNewsTop`) but aren't stored yet: they're worldwide, and the Trends page is per country.

### News sources (`country-context`)

Each news refresh (politics and crisis, every 3 hours per targeted country) asks every provider that covers the country and stores what any of them return (`news_events.source`); the job fails, and retries, only when all of them fail. GDELT is often overloaded (429s), so Google News carries most refreshes.

| Provider         | Key                                       | Coverage                                                                                             |
| ---------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `gdelt`          | none                                      | any country, its media in its official languages                                                     |
| `google_news`    | none                                      | Google News editions (`GOOGLE_NEWS_EDITIONS`), searched with per-language keywords (`NEWS_KEYWORDS`) |
| `guardian`       | `GUARDIAN_API_KEY` (free)                 | GB, US, AU                                                                                           |
| `nyt`            | `NYT_API_KEY` (free)                      | US                                                                                                   |
| `newsdata`       | `NEWSDATA_API_KEY` (free tier, then paid) | any country                                                                                          |
| `gnews`          | `GNEWS_API_KEY` (free tier, then paid)    | any country                                                                                          |
| `event_registry` | `EVENT_REGISTRY_API_KEY` (paid)           | any country                                                                                          |

### X trends (`x-trends`)

- **Source:** X API v2 `GET /2/trends/by/woeid/:woeid` (`packages/sources/src/x-trends.ts`), with an app Bearer token (`X_BEARER_TOKEN` on the worker). Off without it: no schedulers, no requests.
- **Countries:** the users' target countries that X publishes trends for (`X_WOEIDS` in `packages/shared/src/trends.ts`, about 60).
- **Polling:** every 3 hours per country (`x-trends-XX`), 30 trends each, one request at a time. X bills per trend read, so this keeps it to about 240 reads a day per country.
- **Storage:** beside Google's in `trends` (`source = "x"`, post count in `approx_traffic`, live for 4 h after the last poll that saw it) and `trend_series`. X doesn't say when a trend started, so its first sighting stands in.
- **Forecasts:** X is a forecast source like Google Trends and channel history, on by default. A forecast lists X as used only when there were live X trends to match.

The X fixture (`packages/sources/src/fixtures/x-trends-ng.json`) is shaped from X's API reference; there was no key to record a live response.

### Compare (Trends page)

The Trends page lists live trends by source (Google Trends, X), each source in its own section, with a filter. **Compare** shows past comparisons as a table (a row opens its per-trend breakdown). **Begin comparison** opens the flow inline: a Trends pill and a Post pill, each opening a chooser (up to 5 trends from any country or source, kept in `?pick=`; one forecast post, in `?post=`), and Compare. `POST /api/comparisons` queues a `forecast` job with reason `compare` (capped at 40 a day per user); `services/ml/surge_ml/compare.py` matches the post against each trend (embedding similarity → fit), flags them together and one by one, and scores each case like caption ideas: the channel's LightGBM model when it has one, otherwise built-in typical trend effects (`basis: "typical"`, said in the UI). Each lift is against the post's default forecast, which already used the live trends closest to it. Results are saved in `trend_comparisons`; `GET /api/comparisons` lists the latest 10. `GET /api/trends/lookup?ids=` returns picked trends from any country.

## Forecasts (`services/ml`, queues `forecast` and `train`)

The Python service forecasts each post's cumulative target metric (`impressions`, else `views`, else `reach`, whichever the channel reports) for days 0–7 as P10/P50/P90. It writes one `forecasts` row per run.

**Pipeline** (`surge_ml/pipeline.py`):
1. Topics (Claude Haiku 5.5, structured JSON).
2. Embeddings (BGE-M3, stored in `post_topics.embedding`, `vector(1024)` with an HNSW cosine index), and matching against live trends: the channel's own country (from its timezone) feeds the flags and features, and the best match in every polled country feeds the map (`country_matches`).
3. Sensitive-moment and trend-relevance flags: Jev on OpenRouter's Decisions API (`/api/alpha/decisions`), as typed questions (sensitive yes/no, what kind of moment, trend relevance on a 5-level score).
4. Features.
5. A model chosen by the cold-start rules.
6. Monotonic fix (P10 ≤ P50 ≤ P90, each non-decreasing over days).
7. SHAP drivers.
8. Explanation (Haiku 5.5).

**Cold-start rules:**
- **LightGBM** when a promoted model exists and the channel has ≥ 1 post with a result (a full 8-day curve, or a settled total).
- **Channel baseline** (the channel's own recent P10/P50/P90) from 3 such posts.
- **Service prior** otherwise: Surge-wide data for the platform once it has 20 posts, else built-in defaults. With one or two results, it's moved a third or two thirds of the way (in log terms) toward the channel's own.
- **Typical adjustments** (`surge_ml/typical.py`): the two baselines don't read the post, so they're adjusted for its caption (hashtags, a question, a link, length, emoji, trend fit, sensitivity), media (video, image) and time of day (the channel's own timing once it has 8 posts, else a typical curve), capped at ±30%. Each effect is listed as a driver. Caption ideas and Compare use the same rules.
- The app says what each forecast rests on: "Typical estimate, not yet from this channel's results", "From this channel's results, adjusted for this post" or "From the forecasting model".

**Models** (`surge_ml/models.py`): 24 LightGBM quantile models (8 days × P10/P50/P90). They predict log1p of the target relative to the channel's baseline curve, and are calibrated toward 80% P10–P90 coverage with split-conformal widening on the newest 20% of training data. Model files live in `MODEL_DIR/<version>/`, and `MODEL_DIR/current` names the one in use. Every forecast records `model_version`, or `baseline-v1` when it came from the cold-start rules.

**Training and release gate:** `train` runs weekly (Sunday 02:00 UTC, scheduled by the Node worker) once there are ≥ 60 posts with results across all accounts (at least 15 held out). It backtests on a time split, and promotes the new model only if it **beats the naive baseline on pinball loss** with **P10–P90 coverage between 70% and 90%**. These are the defaults agreed for M5 while the product spec's gates aren't in the repo.

**Backtest:**

```bash
cd services/ml
uv run python -m surge_ml.backtest --synthetic   # synthetic dataset with known effects
uv run python -m surge_ml.backtest               # real posts in DATABASE_URL
```

On the synthetic dataset: pinball loss 0.0905 vs 0.1084 naive (16.5% better), coverage 79.6% vs 71.8%, day-7 median error 25.0% vs 30.2%.

**Paid calls are opt-in.** With `SURGE_LLM_MODE=offline` (the default), topics, flags and explanations come from built-in rules and nothing paid is called. `live` needs `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY`. Any failed, refused or invalid model answer falls back to the offline rule, and the forecast records `llm_mode` (`live`, `partial` or `offline`). Tests use recorded-shape responses (`services/ml/tests/fixtures`) through mock transports. `SURGE_EMBEDDER=hash` is a deterministic stand-in for BGE-M3. Production uses `bge-m3` (`uv sync --extra embeddings`).

## Post page (`/posts/:id`)

`GET /api/posts/:id/forecast` returns the forecast to show, whether a newer one is on its way, the actuals so far, and the pre-publish re-check. For a sent post, the forecast shown is the last one made before it went out, so the comparison with actuals is fair. The page shows:

- **7-day forecast:** the cumulative P10–P90 band and median (Recharts), with actuals drawn on top once metric snapshots arrive, and a table view. Chart colours are the `--color-chart-*` tokens in `@surge/ui`, checked for colour-blind separation and 3:1 contrast in light and dark themes.
- **Drivers:** the SHAP drivers with their effect on the day-7 median, or the cold-start basis.
- **Best times to post** (drafts and scheduled posts): the best hour per day over the next 7 days, top 3, each with its expected change against the post's current time (or a typical slot, for drafts). Candidates are 07:00–22:00 in the channel's timezone. Scores come from the LightGBM day-7 median when a model forecasts the post, plus the channel's own timing (smoothed by hour once it has 8 posts with full metrics); with neither, a mild typical curve, and the page says so. Slots that beat the current time by less than 3% aren't shown. Surge can't reschedule (Buffer is read-only); the user changes the time in Buffer.
- **Sensitive moment:** a warning with the reason, from Jev (or the offline rules) on the post and the trends it's near.
- **Where it's trending:** a d3-geo map of the 10 polled countries, shaded by how closely the post matches what's trending there, with the channel's country outlined, plus the same as a list. The map and chart load as separate chunks.
- **Forecast vs actual** (sent posts): the latest day's actual against the band (below, inside or above), its error against the median, and how many days landed inside the range.

**Pre-publish re-check:** `buffer-sync` queues a delayed `forecast` job (`reason: pre-publish-recheck`) for 30 minutes before each scheduled post's due time (`posts.recheck_scheduled_for` records which time). A reschedule queues a new one, and the old job finds the post moved and skips itself as stale, as it does if the post went back to draft or out early. A post scheduled less than 30 minutes ahead isn't re-checked: its new or changed forecast has only just run. The re-check forecasts the post against live trends. The page then shows whether it raised the sensitive flag, how far the day-7 median moved since the forecast before it, and any trends it matches now that it didn't before.

### Channels tab: performance across channels

Buffer stores one post per channel, so a post sent to several channels is several posts with the same text at the same minute (`composedKey` in `packages/shared/src/channels.ts`; the posts list groups rows by the same key). `GET /api/posts/:id/channels` returns, for the post and its siblings:

- **Share:** each channel's share of the combined day-7 most likely reach, drawn as a doughnut with each network's icon. Shares are a guide when the networks count different things (views, impressions).
- **Rating:** the channel's forecast against its own usual day-7 result (the median of its last 30 sent posts, once it has 3): strong from 1.2×, weak below 0.8×, else typical.
- **X adjustment:** X trends describe activity on X, so they flatter X channels in a comparison. When a forecast used X trends, the part of its trend driver's lift that came from X (X's share of the matched trends, by match score) is taken out before shares and ratings are worked out. The tab can show the unadjusted split.

## Caption ideas (release 2)

On an unsent post with a forecast, **Suggest captions** queues a `forecast` job with `reason: "captions"` (`POST /api/posts/:id/captions`; the page follows it at `GET /api/posts/:id/captions/requests/:jobId`). The ML worker (`services/ml/surge_ml/captions.py`) writes up to three rewrites and scores each against the original caption, then saves them to `caption_variants` (`GET /api/posts/:id/captions` returns the latest, marked stale once the post changes in Buffer).

- **Writing:** Claude Haiku 5.5 with structured output, briefed with the platform's character limit, the drivers holding the forecast back, any sensitive reason and the trends in the user's countries. A rewrite that drops a link or @mention, goes over the limit or repeats the original is discarded. Offline, or if none survive, built-in rules write them instead: fewer hashtags, a shorter caption, the link in the first comment (LinkedIn, Facebook), a closing question, hashtags from the topics, a tie-in to a close trend.
- **Scoring:** every caption, the original included, goes through embedding → trend fit in the user's countries → sensitive and trend flags → features. The score is the LightGBM day-7 median when the channel has a model; before that, a mild built-in estimate of typical content effects (the baselines ignore text), which the page says. A rewrite's lift is applied to the default forecast's day-7 P10/P50/P90. Rewrites forecast to do worse are dropped, unless they steer clear of a sensitive moment. Each comes with what changed ("5 hashtags instead of 9").
- **Using one:** Surge never edits posts, so **Copy caption** puts it on the clipboard to paste into Buffer; the forecast updates after the change syncs.
- **Cost:** live mode makes one Haiku call per request plus a Jev flags call for each caption scored (up to four), so requests are capped at 20 per user per day.

## Country analysis (release 2)

In a post's summary on `/posts`, each target country under **Trend fit by country** opens its own analysis in the same modal.

- **What's shown:** the trend fit; when the post goes out there (local time across the country's time zones, and whether that's night-time anywhere); a note on how it could land, as factors (trends, timing, demographics, socio-economic, politics, culture), each marked helps, hurts or watch; the country's live trends from Google and X, closest to the post first; and public facts about the country.
- **Country facts:** World Bank World Development Indicators (CC BY 4.0): population, share of women, age bands, urbanisation, internet use, GDP per person, unemployment, youth unemployment and the Gini index, each with its year. They're a snapshot in `packages/shared/src/country-facts.data.ts`; refresh it about once a year with `node packages/shared/scripts/country-facts.ts`. They describe the country, not the post's audience: Buffer doesn't report results by country or demographic, and the page says so.
- **Holidays, news and languages:** the worker's `country-context` queue keeps, for every targeted country, public holidays for this year and next from [Nager.Date](https://date.nager.at) (weekly, `public_holidays`) and the last 48 hours of political and crisis stories from the country's own media via the [GDELT DOC API](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) (every 3 hours, `news_events`, kept 7 days). Both are free and keyless; GDELT allows one request every 5 seconds, so the queue runs one job per 10 seconds. Languages come from a Unicode CLDR snapshot (`packages/shared/src/country-languages.data.ts`; refresh with `node packages/shared/scripts/country-languages.ts`). The view shows a holiday on or near the post's day, the latest headlines with links, and the languages spoken; the note uses all three (a holiday that day, a crisis or political story it could collide with, how widely English is spoken).
- **Google searches:** the view shows search interest over 7 days in the post's main topic in that country (the forecast's first topic, through the keyword job and its cache), with how it moved in the last day. The note uses it only when it's real data, never the fake vendor's samples.
- **The analysis:** opening a country without one queues a `forecast` job with `reason: "country"` (`POST /api/posts/:id/countries/:code`, followed at `…/requests/:jobId`), carrying the facts and local time the API worked out. The ML worker (`services/ml/surge_ml/country.py`) scores the country's live trends against the post, then writes the note: Claude Haiku 5.5 with structured output in live mode, built-in rules otherwise. Saved to `country_analyses`; `GET /api/posts/:id/countries/:code` returns the latest, marked out of date when the post changes or after 24 hours.
- **Guardrails:** the note uses only the data given. It never describes the race, ethnicity, religion or political views of people or of the post's audience, and for politics it names only live political topics in the trends and headlines that the post could collide with.
- **Cost:** one Haiku call per analysis, capped at 30 per user per day.

## Audience insights (release 2)

Settings → **Integrations** (`/settings/integrations`; `/connect` redirects there) shows the Buffer connection, and **Your audience** there lets a user connect their own Instagram business or creator account (through Meta's Unified Login) or YouTube channel, read-only. The country view then shows where their own followers or viewers are ("18% of your Instagram followers, 2nd biggest country") with the audience's main age band and gender split, and the country note leads with it. Each platform is hidden until its app is set up.

- **Flow:** `GET /api/integrations/:platform/connect` sets a signed, 10-minute state cookie and redirects to the platform; `/callback` checks the state belongs to the signed-in user, exchanges the code (then sends the user back to `/settings/integrations`), stores the tokens encrypted with `BETTER_AUTH_SECRET` in `audience_connections`, and queues an `audience-sync` job. `DELETE /api/integrations/:platform` disconnects (and revokes the Google grant).
- **Sync:** the worker syncs each connection daily (`audience-sync`), renewing tokens first: Instagram's 60-day tokens when under a week is left, Google's hourly ones from the refresh token. The latest breakdown is kept in `audience_snapshots`. A revoked grant marks the connection "Connect again" instead of retrying.
- **Data:** Instagram `follower_demographics` (last 90 days; not given under 100 followers); YouTube Analytics views by country and viewer share by age and gender (last 90 days; small channels may get none). Age and gender are for the whole audience: neither platform gives them per country.
- **Setting up Instagram (Unified Login):** Meta's [Instagram API with Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started). In [Meta for Developers](https://developers.facebook.com/apps), create an app with the **Manage messaging & content on Instagram** use case, owned by your business portfolio. Under **Use cases → Manage messaging & content on Instagram → Customize → API setup with Unified login**, create a configuration: keep `instagram_basic`, add `instagram_manage_insights`, skip the ad account, and set the redirect URL to `https://<your web origin>/api/integrations/instagram/callback`. Set `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` (the Meta app's, from App settings → Basic) and `INSTAGRAM_CONFIG_ID` (the configuration's `config_id`) on the api and worker. Set the **Deauthorize callback URL** to `https://<your web origin>/api/integrations/instagram/deauthorize` and the **Data deletion request URL** to `https://<your web origin>/api/integrations/instagram/data-deletion`. Until App Review grants Advanced Access (and the app is Live), only people with a role on the app can connect.
- **How Unified Login works here:** the consent screen is `facebook.com/dialog/oauth` with the `config_id`; users pick their business portfolio and the Instagram account to share. The code becomes a Business Integration System User token (`graph.facebook.com`), owned by their portfolio; Forecast reads its expiry from Meta's token debugger, and since Meta documents no refresh for it, an expired one asks the user to connect again. The account comes from `/me/assigned_instagram_accounts` (the first, if several are shared) and follower breakdowns from `/{account}/insights` on `graph.facebook.com`. Users need a Meta business portfolio to connect.
- **Setting up YouTube:** in [Google Cloud Console](https://console.cloud.google.com), enable the YouTube Analytics API and YouTube Data API v3, configure the OAuth consent screen with the scopes `yt-analytics.readonly` and `youtube.readonly`, and create an OAuth client (Web application) with the redirect URI `https://<your web origin>/api/integrations/youtube/callback`. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the api and worker. While the consent screen is in testing, only listed test users (up to 100) can connect; publishing needs Google's verification.
- **Tests:** the Instagram and YouTube fixtures are shaped from Meta's and Google's API references; there were no live grants to record from.

## Anonymised benchmarks (release 2)

Each post's summary compares its 7-day forecast with how similar sent posts usually did: "Instagram image posts in the evening usually get 1.8K–4.6K impressions in 7 days. Yours is forecast within it."

- **Opt-in:** Settings → **Benchmarks** (`user_preferences.share_benchmarks`, off by default; `PUT /api/preferences/benchmarks`). Everyone sees benchmarks; only opted-in users' results feed them. Before inviting other users, say this in the privacy policy.
- **Rebuild:** nightly at 04:00 UTC the worker's `benchmarks` job pools opted-in users' posts sent in the last 180 days, using each post's day-7 total of its metric. Groups are platform × metric × content type (video, image, link, text) × posting time in the channel's time zone (morning, afternoon, evening, night), plus coarser groups ("any"). Grouping lives in `packages/shared/src/benchmarks.ts`, shared by the worker and the API.
- **Privacy:** each account adds at most its 50 latest posts per platform and metric, and a group is stored only with at least 20 distinct accounts (`BENCHMARK_MIN_ACCOUNTS`): the table never holds a figure one account could be read from. The table keeps counts and the 25th, 50th and 75th percentiles only, never posts or accounts.
- **Lookup:** `GET /api/posts/:id/benchmark` returns the most specific group there is and where the forecast sits (below, within or above the middle half).

### Release 1 acceptance criteria

The product spec isn't in the repo, so M6 is accepted against these (each has a test):

1. Signing in with Buffer imports drafts, scheduled posts and posts sent in the last 7 days; Buffer is never written to. (`buffer-sync.test.ts`, `read-only.test.ts`)
2. Each of those posts gets a forecast with P10/P50/P90 for days 0–7 (ordered and non-decreasing), drivers, an explanation and the model version. (`test_pipeline.py`)
3. The post page shows the band, drivers, explanation, map and sensitive flag; unsent posts show best slots; it says when a forecast is still on its way or out of date. (`forecasts.test.ts`)
4. Best slots fall inside the next 7 days at most one per day, follow the channel's own best hours when it has history, and aren't suggested when the current time is already as good. (`test_slots.py`)
5. Every scheduled post is re-checked 30 minutes before it goes out, at its current due time only, and the page shows what changed. (`buffer-sync.test.ts`, `schedule.test.ts`, `test_pipeline.py`, `forecasts.test.ts`)
6. Sent posts compare actuals from metric snapshots with the forecast made before sending. (`forecasts.test.ts`, `forecasts.test.ts` in `packages/shared`)
7. No paid API is called in tests or by default.

## Alerts (spec: `docs/specs/alerts.md`)

An alert watches the trends around a scheduled post and acts when its topic peaks.

- **Create:** the post page's **Create alert** opens a three-step dialog. Keywords come from the post's hashtags, its forecast topics and caption phrases (`GET /api/posts/:id/alert-suggestions`, marked when already trending) or are added, up to 9, ranked by dnd-kit drag (pointer or keyboard) or up/down buttons. Then the interval (15 min–4 h, default 30), countries, sources (Google, X, search interest, news) and end, then up to 3 triggers. One live alert per post, 10 per user.
- **Checks:** the worker keeps one `alert-check` job scheduler per active alert (`reconcileAlerts`, every minute), ends alerts whose post went out, was deleted or whose end passed, and deletes ended ones after 7 days. The ML worker scores each check (`surge_ml/alerts.py`): per keyword and country, the best embedding fit to a live Google/X trend weighted by its volume rank, search-interest change from the keyword cache (a miss queues a `trends-keyword` lookup, capped at 300 per user per day), and headlines naming it in the last 6 h against its 7-day rate. Each signal becomes a 0–99 percentile against the keyword's own 14 days (from 48 checks), else every alert's in that country, else fixed anchors; the keyword score mixes them (0.5/0.3/0.2, missing ones re-weighted) in its best country, and the alert score is the higher of the rank-discounted best keyword and the rank-weighted mean (rank r weighs 0.75^(r−1)). Checks are a TimescaleDB hypertable kept 90 days.
- **Triggers:** rise to or fall below a threshold for 1–3 checks in a row; once, or again after a cooldown once the score has moved back 10. Never after the post's due time. Fired actions go to the `alert-action` queue (Node worker, `alert-actions.ts`): in-app notification, email (Resend; respects Settings → Notifications and quiet hours in the channel's timezone, unless the post is due within 2 hours; 20 a day), a suggested time from the forecast's best slots, caption ideas tied to the trend, and a hold warning when a matched trend is sensitive (Jev). Each is idempotent per trigger, check and action. Forecast never changes the post in Buffer: messages link to Buffer instead.
- **Where it shows:** a pill on Posts cards (Watching / Fired / Paused / Ended) and a **With alerts** filter; the post page's **Alerts** tab (score chart with thresholds and fire markers, keyword breakdown, activity feed); `/alerts`; a notification bell in the top bar; and an Alerts section on `/accuracy` (precision of 70+ scores against keywords trending within 6 h, and recall of those trends).
- **Email setup:** create a Resend account, verify `postforecast.xyz` (SPF/DKIM records in Cloudflare DNS), and set `EMAIL_API_KEY` and `EMAIL_FROM` on the worker. For delivery status, add a webhook in Resend to `https://app.postforecast.xyz/api/webhooks/email` (events: delivered, bounced, complained, failed) and set its signing secret as `EMAIL_WEBHOOK_SECRET` on the api.

## Forecast accuracy (`/accuracy`)

`GET /api/accuracy` compares each sent post's forecast, the last one made before it went out (forecasts made after posting don't count), with its day-7 result over the last 180 days: the typical error (median |actual − P50| / P50), the share inside P10–P90 (aim about 80%), the bias, each by basis, and the latest 50 posts. The page is linked from Posts.

## Buffer API budget and sync cadence

Buffer's limits for OAuth app clients grow slowly with the number of users, and every connection shares them: per 15 min, 100 requests plus 10 per authorized user; per 24 h, 500 plus 25; per 30 days, 15,000 plus 100 (see Buffer's "Rate Limits" guide). So `buffer-sync` is adaptive (`apps/worker/src/sync-cadence.ts`, `buffer-budget.ts`):

- **Cadence:** the scheduler fires every 15 minutes. A tick syncs only when the connection is _hot_ (a scheduled post due within ±3 h, or a post sent in the last 3 h). Otherwise the connection syncs once its last sync is an hour old. A connection that has never synced, or whose last sync failed, syncs straight away.
- **Budget:** every Buffer response's `RateLimit` and `RateLimit-Policy` headers are kept in Redis (`buffer:rate-limit`). When a 24 h or 30-day window is being spent faster than an even pace (more than 10% of its quota ahead), the budget is _tight_: hot connections sync hourly and idle ones every 6 hours. Below 10% of any window it's _low_: only a connection's first sync runs, "Sync now" included.
- **Sync now:** one manual sync per connection per 2 minutes, and at most 12 a day (a Redis set per connection and UTC day). Past that the API answers 429.
- **429s:** the job waits Buffer's `Retry-After` plus up to 60 s of jitter, at most 5 times and never for a lockout over 6 hours; then it fails, reports to Sentry, and the next scheduled tick tries again.
- **Identity:** every Buffer request, including token exchange and refresh, sends `User-Agent: Forecast/1.0 (+https://postforecast.xyz)`, as Buffer's Terms of Use (§6.4) ask.
- **Structure:** organizations and channels are re-read every 6 hours, or at once when a post names a channel Surge hasn't seen. Most syncs are a single `Posts` read.
- **Metrics:** the `SentPostMetrics` read happens only when a post in the 8-day window has no metrics yet, or one of its snapshots is due within 75 minutes.

Measured on the fixtures (`sync-cadence.test.ts`), a day with one hot window costs **43 requests** (33 syncs). At that rate the 30-day window (15,000 + 100 per user) is the one that binds, at about 12 users (43 × 30 = 1,290 requests a user against 100 each adds), so with more users the budget turns _tight_ and the worker slows to fit. Faster syncing for many users needs a higher limit from Buffer (developersupport@buffer.com).

## UI

`packages/ui` (`@surge/ui`) is the design system, ported from MeetPay's:

- `theme.css`: Tailwind v4 tokens (colour, type scale, radii, focus ring) for light, dark and pitch-black themes. The palette is "Violet & Mint" from [webgradients.com/palette](https://webgradients.com/palette): primary `#8b5cf6` (`#7c4ddf` for text and buttons, AA), dark `#0f172a`, surface `#f7fdfb`, accent `#2dd4bf`.
- `recipes.ts`: class recipes (`button()`, `input()`, `field`, `card()`, `badge()`, `alert()`, `pageTitle`, `tabs`, `table`…). Use them in `className`, merged with `cn()` from `apps/web/src/lib/utils.ts` when overriding.

In `apps/web`: Google Sans via Fontsource, Hugeicons (`src/components/icons.tsx`), Sonner toasts styled in `src/components/ui/sonner.tsx` (`toast.success(title, { description })`), the theme switcher in the account menu (`src/lib/theme.ts`), and `AppShell` with a white top bar (a bottom tab bar on phones).

## Exports (`/exports`)

`GET /api/exports/forecasts.csv` and `/api/exports/forecasts.pdf` take `from` and `to` (UTC dates, inclusive, at most 366 days apart; by default the last 30 days and the next 14, so scheduled posts are included), plus optional `channelId` and `status`. Each post's time is when it went out, else when it's due, else when it was written. Both formats use the same rows (`apps/api/src/exports/rows.ts`), with the same forecast as the post page (for sent posts, the last one made before sending):

- **CSV:** one row per post with its full text, day-7 forecast (low, median, high), method and model version, the latest actual and whether it landed below, inside or above the range, its error against the median, the sensitive flag and the best slot. UTF-8 with a BOM for Excel; fields that a spreadsheet would read as formulas (`=`, `+`, `-`, `@`) are prefixed with `'`.
- **PDF** (pdf-lib): a summary (posts, results inside the range, median error, sensitive posts) and a table, A4 landscape. The standard PDF fonts cover Latin text only, so emoji and other scripts are left out of the PDF; the CSV keeps them.

Exports stop at 5,000 posts (`x-surge-truncated: true`, and a note in the PDF).

## Deployment

**Railway** (project `forecast`, private networking): `api` (public domain `api-production-dd4f.up.railway.app`), `worker`, `ml` (volume at `/models`, which also caches the BGE-M3 weights), `postgres` and `Redis`. Services are deployed with `railway up --service <name>` from the repository root. The code lives in the private GitHub repo `chikeozulumba/buffer-surge`, where CI runs on every push.

- **postgres:** the same `timescale/timescaledb-ha:pg18` image as local Docker (TimescaleDB and pgvector; Railway's TimescaleDB templates are Postgres 16/17). A volume is mounted at `/var/lib/postgresql/data` with `PGDATA` in a subfolder, and `RAILWAY_RUN_UID=0`, because Railway volumes are root-owned; the image's entrypoint drops to `postgres` itself. Its `DATABASE_URL` variable points at the private domain, and the other services reference it.
- **App services:** each builds from the repository root with its Dockerfile. Their settings (and the volumes, Redis and Postgres) live in `.railway/railway.ts`, Railway's infrastructure-as-code file (it replaced the deprecated per-service `railway.json`). Secrets stay in Railway as `preserve()`d variables, never in the file. `railway config plan` shows drift from production; `railway config apply` applies changes:

| Service  | Dockerfile               | Notes                                                                                                                                 |
| -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `api`    | `apps/api/Dockerfile`    | pre-deploy `node packages/db/src/migrate.ts`; health check `/api/health`                                                              |
| `worker` | `apps/worker/Dockerfile` | no domain                                                                                                                             |
| `ml`     | `services/ml/Dockerfile` | CPU-only torch (PyTorch's CPU index on Linux), `SURGE_EMBEDDER=bge-m3`; first start downloads about 2.3 GB of weights to `/models/hf` |

Variables: `DATABASE_URL` and `REDIS_URL` reference the `postgres` and `redis` services' private URLs. `BETTER_AUTH_SECRET` is the same on `api` and `worker`, since the worker decrypts the Buffer tokens. `BETTER_AUTH_URL` is the web origin. `ml` runs with `SURGE_LLM_MODE=live`, which makes paid Haiku 5.5 and Jev calls on every forecast and needs `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY`. The Node clients connect to Redis over IPv4 or IPv6 (`family: 0`), since Railway's private network can be IPv6-only.

**Backups:** Railway's volume backups need a Pro workspace, so the worker takes its own. A `db-backup` job runs `pg_dump --format=custom` at 03:00 UTC (and on start if today's is missing) over the private network into the `backup-volume` mounted at `/backups` (`BACKUP_DIR`), keeping 7 days (`apps/worker/src/db-backup.ts`). The worker image includes `postgresql-client-18` to match the server. They protect against bad migrations, deletes and a lost Postgres volume, not against losing the Railway project. To restore one into an empty TimescaleDB database:

```bash
psql "$DATABASE_URL" -c "SELECT timescaledb_pre_restore();"
pg_restore --no-owner --dbname "$DATABASE_URL" forecast-YYYY-MM-DD.dump
psql "$DATABASE_URL" -c "SELECT timescaledb_post_restore();"
```

**ML volume:** BGE-M3 takes about 2.3 GB of the 5 GB volume (the Hobby plan's maximum). The model is downloaded without the repo's 2.3 GB ONNX copy of the weights, which this service never loads. On start the `ml` service removes half-finished downloads, cached ONNX files and model revisions no longer in use, keeps only the current model and the two newest others, and logs a `storage:` line with free space and the biggest entries (`surge_ml/storage.py`); training prunes again after each promotion.

**Error tracking:** set `SENTRY_DSN` on `api`, `worker` and `ml` to report errors to Sentry (off when unset). The API reports unexpected 5xx errors; the workers report jobs only once their retries are used up (a revoked Buffer grant is the user's to fix, so it isn't reported). Cookies, headers, query strings, request bodies and (in Python) local variables are never sent, so post text and tokens stay out.

**Cloudflare** (`surge-web` Worker on workers.dev):

```bash
pnpm --filter @surge/web build
pnpm --filter @surge/web exec wrangler secret put API_ORIGIN    # the Railway api URL
pnpm --filter @surge/web exec wrangler deploy
```

**Buffer:** the OAuth app client must list `https://<web origin>/api/auth/callback/buffer` as a redirect URI.

**Smoke tests:**

```bash
node scripts/smoke.ts https://<web origin>   # production: Worker → API → Postgres/Redis → OAuth start
pnpm --filter @surge/web e2e                 # Playwright: sign in (Buffer mocked), open a forecast, export
```

The production smoke test doesn't sign in, because that needs a real Buffer account. After a deploy, sign in once by hand and open a post. The Playwright test runs the production web bundle in `wrangler dev` (https on :5180) in front of the API (:3100, `apps/api/e2e/server.ts`), with Buffer's token and `account` calls answered by the API test fixtures and its authorize page intercepted in the browser.

## Domains and the public site

- **postforecast.xyz:** the public site (`apps/site`): the landing page, `/terms` and `/privacy`. Static pages built with Vite on the Surge tokens, served by the `forecast-site` Worker (`wrangler.jsonc`, custom domain). The company name, contact address, country and effective date live in `apps/site/src/site.config.ts`; `pnpm --filter @surge/site deploy` refuses to run until the company name is set. The legal pages are written from what the code does (what's read, stored, sent where and for how long): update them when that changes, and have them reviewed by a lawyer.
- **app.postforecast.xyz:** the app (`apps/web`, the `surge-web` Worker, custom domain in its `wrangler.jsonc`). The sign-in page and account menu link to the terms and privacy policy (`apps/web/src/lib/site.ts`).
- **Switching the app's origin:** set `BETTER_AUTH_URL=https://app.postforecast.xyz` on the Railway api, and at the same time update the redirect URIs that use it: Buffer's app client (`/api/auth/callback/buffer`), Meta's Unified Login configuration and callbacks (`/api/integrations/instagram/…`) and the Google OAuth client (`/api/integrations/youtube/callback`). Sign-in breaks until Buffer's redirect URI matches.
- **Email:** `privacy@postforecast.xyz` needs Cloudflare Email Routing (or a mailbox) before the pages go live.

## Onboarding tour

A first-time guided tour built on [driver.js](https://driverjs.com) (`apps/web/src/components/Tour.tsx`), styled with the theme tokens in `Tour.css`: six steps on `/posts` (once there are posts) and six on a post's page. Steps point at `data-tour` attributes or ARIA landmarks, and any whose element isn't laid out (a phone layout, a sent post, no caption ideas) are left out. Starting a tour records it in `user_preferences.tours_seen` (so it shows once, however it ends) (`PUT /api/preferences/tours`), so it doesn't come back on another device; **Take the tour** in the account menu clears that (`DELETE /api/preferences/tours`) and replays the tour for the current page.

## Checks

```bash
pnpm lint && pnpm typecheck && pnpm test           # Node (tests need docker compose up)
pnpm --filter @surge/web e2e                        # Playwright smoke test (needs the dev cert)
cd services/ml && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest
```

## Layout

| Path                     | What                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------ |
| `apps/web`               | React + Vite SPA; `worker/` is the Cloudflare Worker that proxies `/api/*`           |
| `apps/api`               | Hono API on Node (Better Auth, routes, exports)                                      |
| `apps/worker`            | BullMQ workers (Buffer sync, trends, metric snapshots, re-checks)                    |
| `services/ml`            | Python forecasting service (BullMQ `forecast` / `train` queues)                      |
| `packages/db`            | Drizzle schema, migrations, custom SQL in `sql/pre` and `sql/post`                   |
| `packages/shared`        | zod schemas, queue names and payloads (mirrored in `services/ml/surge_ml/queues.py`) |
| `packages/buffer-client` | read-only Buffer GraphQL client (query allow-list) and OAuth token refresh           |

Node apps run TypeScript directly with Node's built-in type stripping, so there's no build step for the API or workers. Imports use `.ts` extensions.
