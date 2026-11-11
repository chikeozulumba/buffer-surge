# Alerts: product and build spec

**Status:** draft for review · **Owner:** product · **Release:** 3 (needs approval before work starts, per CLAUDE.md)

## 1. Summary

Alerts let a user watch the trends around a scheduled post and act when the moment is right. The user picks up to 9 keywords from the post, ranks them by importance, and Forecast checks them against its data sources on a schedule (every 30 minutes by default). Each check gives the alert a **trend score from 0 to 99**. When the score crosses a threshold the user set, a **trigger** fires its actions: an email telling the user to post now, a suggested new time, and other actions listed in §7.

## 2. Problem and goals

Forecast already tells a user how a post is likely to do and which trends it fits _right now_. It doesn't watch for the trend to arrive. A post scheduled for Friday about a product launch, a match or a holiday can miss the hour when its topic peaks, or land in the middle of a sensitive news cycle.

**Goals**

1. A user can set up an alert on a scheduled post in under a minute, mostly by accepting suggested keywords.
2. The trend score is explainable: the user can see which keyword, source and country moved it.
3. Triggers reach the user in time to act, and never repeat the same message.
4. The alert history shows every check and every action, so the user can trust (or tune) it.

**Non-goals (this release)**

- Alerts on drafts with no time, or on sent posts.
- Watching keywords with no post attached (a "keyword monitor"). Possible later; the data model allows it.
- Changing posts in Buffer. See §7.2: Forecast is read-only today.

## 3. Users and stories

- As a user with a scheduled post, I create an alert from the post page so I hear when its topic starts trending.
- I start from keywords Forecast suggests (the post's hashtags and topics) and add my own.
- I drag keywords into order of importance; the first counts most.
- I choose how often Forecast checks (default every 30 minutes).
- I set a trigger: when the score reaches a threshold, email me to post now (and later: other actions).
- On the Posts page I can tell at a glance which posts have alerts and which have fired.
- I open an alert's history to see how the score moved, what fired and what was sent.
- I pause, edit or delete an alert at any time. It ends by itself when the post goes out or is deleted.

## 4. User experience

### 4.1 Create Alert (post page)

- A **Create alert** button on the post page header, next to "View on …", for posts that are scheduled (or drafts with a due time) and not deleted. If the post already has an alert, the button reads **Alert: 72** (the latest score) and opens the alert.
- It opens a modal (the existing `Dialog`, wider: `min(720px, 100vw − 32px)`), in three short steps shown as a stepper. The steps are a true sequence, so they're numbered.

**Step 1: Keywords**

- **Suggestions**, as selectable chips in two groups:
  - **Hashtags** from the post text (`#autumn` → `autumn`).
  - **From the text**: the post's topics from its latest forecast (Haiku when live, keyword rules offline; already stored in `forecasts.topics`), plus noun phrases from the caption.
  - Each chip shows a small "trending now" mark when it already matches a live trend.
- **Add a keyword**: a text field (Enter adds). 2–60 characters, trimmed, case-insensitive, de-duplicated against the list.
- **Your keywords**: the chosen ones as a vertical list, **sortable with dnd-kit**. Position = rank, shown as 1–9; the top keyword counts most (§6.3). Maximum **9**; at 9 the add field and suggestions disable with "9 is the most an alert can watch".
- Each row: drag handle, rank, keyword, a source tag (Hashtag / Text / Added), remove.
- Keyboard and screen readers: dnd-kit's `KeyboardSensor` with `sortableKeyboardCoordinates`; Space picks up, arrows move, Space drops; live-region announcements ("autumn knitwear moved to position 2 of 5"). Rows also have Move up / Move down buttons in a menu for users who can't drag.

**Step 2: Watch**

- **Check every**: 15 min, **30 min (default)**, 1 h, 2 h, 4 h. (Below 15 minutes adds cost without new information: Google trends refresh hourly and X every 3 hours; see §8.)
- **Countries**: the user's target countries, pre-selected, editable (1–5).
- **Sources**: Google Trends, X, search interest (DataForSEO), news (GDELT). All on by default; a source that isn't set up in this environment shows as unavailable.
- **Stop watching**: when the post goes out (default), or at a set time.

**Step 3: Triggers**

- One or more triggers. Each: **When** the score **rises to or above** (or **falls below**) a threshold (slider, 0–99, default 70) — **Then** one or more actions (§7) — **Repeat**: once (default), or again after a cooldown (1–24 h).
- A live preview: "With the score at 41 now, this wouldn't fire yet."
- **Create alert** saves it and runs the first check straight away; the modal closes to the post page, where an Alerts tab now shows it (§4.3).

### 4.2 Posts page

- A card whose post has an alert shows a pill in the card header, before the status pill:
  - **Watching · 41** (neutral) while active.
  - **Fired · 78** (brand colour) when a trigger fired in the last 24 hours.
  - **Paused** (muted) and **Ended** (muted, for 7 days after the post went out).
- Hover/focus shows the top keyword and the last check time.
- A filter chip **With alerts** on the Posts page filters to them.
- The post summary modal shows the alert's score and a link to its history.

### 4.3 Alert history (post page → Alerts tab)

A new tab on the post page, **Alerts**, beside Overview, Insights, Recommendations and History:

- **Header:** state, score now, the trigger thresholds, next check time, and Pause / Edit / Delete.
- **Score over time:** a line chart of the score per check (Recharts, `@surge/ui` tokens), with each threshold as a dashed reference line and a marker where a trigger fired. Hover shows the check's top contributors.
- **Keywords:** each keyword's latest sub-score (0–99), its best matching trend (term, source, country, volume) and momentum (rising / steady / falling).
- **Activity:** a reverse-chronological feed, filterable (All / Triggers / Notifications / Changes): checks that moved the score by 10 or more, triggers fired, emails sent (delivered / bounced), edits, pauses, and the alert ending. Each check row expands to its full breakdown.

An account-wide **Alerts** page (`/alerts`, linked from the Posts header) lists every alert with post, state, score, last fired, and links to each history.

## 5. Keyword extraction

| Source   | How                                                                              | Notes                                                           |
| -------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Hashtags | `#(\w{2,})` from the post text, split camel case (`#AutumnDrop` → `autumn drop`) | Same tokenizer as `surge_ml/text.py`                            |
| Topics   | `forecasts.topics` of the latest default forecast                                | Haiku when live, offline rules otherwise                        |
| Phrases  | Up to 5 noun phrases from the caption, by the ML worker on request               | Only if topics give fewer than 3                                |
| Added    | User input                                                                       | Normalised with `normalizeTerm` (`@surge/sources`) for matching |

Suggestions come from `GET /api/posts/:id/alert-suggestions` (no LLM call at request time; topics are already stored).

## 6. Scoring

### 6.1 Signals per keyword and country

Each check, for every keyword `k` and target country `c`:

| Signal                  | Source                                                        | What it measures                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Trend match** `m`     | Live trends (Google RSS, X) already stored in `trends`        | Best embedding similarity between `k` and a live trend, as fit 0–1 (`trend_fit` in the ML worker), weighted by the trend's volume rank in that country |
| **Search momentum** `s` | DataForSEO keyword interest (cached 1 h per term and country) | `interestChange`: last 24 h vs the days before                                                                                                         |
| **News pulse** `n`      | GDELT headlines stored per country                            | Headlines matching `k` in the last 6 h vs its 7-day hourly average                                                                                     |
| **Sensitivity**         | Jev flags on the matched trends and headlines                 | Not part of the score; a separate flag that can fire "hold" triggers                                                                                   |

No new polling of X or Google happens for alerts: checks read what the worker already stores. Only search momentum may call DataForSEO, and only on a cache miss.

### 6.2 Raw to percentile

Each signal is turned into a **percentile (0–99)** against a reference distribution, so different sources and keywords compare fairly:

- **The keyword's own history** (its raw values over the last 14 days of checks) once it has at least 48 checks.
- Before that, **the population**: the same signal for every alert keyword in that country over the last 14 days (cold start).
- With no population yet (first users), fixed anchors calibrated on fixtures (e.g. trend fit 0.5 → 60th percentile).

Keyword score per country: `K(k,c) = round(0.5·P(m) + 0.3·P(s) + 0.2·P(n))`. Missing signals drop out and the weights re-normalise (e.g. no DataForSEO → `0.625·P(m) + 0.375·P(n)`).

### 6.3 Alert score

- Per keyword, the best country: `K(k) = max over c of K(k,c)`. The breakdown keeps which country.
- Ranks weight the keywords: rank `r` (1 = top) has weight `w_r = 0.75^(r−1)` (1, 0.75, 0.56, …, 0.10 for rank 9).
- **Alert score** `A = round( max( max_r K(k_r)·(0.75 + 0.25·w_r), Σ w_r·K(k_r) / Σ w_r ) )`, clamped to 0–99.
  The first term lets one keyword that's genuinely spiking fire the alert even when the others are quiet, discounted for lower ranks (rank 1 counts in full, rank 9 at about 78%); the weighted mean rewards broad momentum. (An earlier draft used `max(K(top), mean)`, which ignores ranks because the mean can never exceed the top keyword.)
- Each check stores `A`, every `K(k,c)`, every signal (raw and percentile), and the top 3 contributors.

### 6.4 Accuracy and evaluation

- Backtest the score against history once there are 30 days of checks: how often a score ≥ 70 preceded the keyword appearing in the top 20 trends within 6 hours (precision), and how many such trend appearances it missed (recall). Shown on `/accuracy` as an Alerts section.
- Thresholds and weights live in one config module (`packages/shared/src/alerts.ts`) so they can be tuned without code changes elsewhere.

## 7. Triggers and actions

### 7.1 Trigger semantics

- **Condition:** `score ≥ T` (rising) or `score < T` (falling), evaluated after each check.
- **Debounce:** fires when the condition is true on **2 consecutive checks** by default (1 for 15-minute checks is too noisy; configurable 1–3), to avoid firing on one noisy reading.
- **Once / repeat:** once per alert by default; with repeat, not again until the cooldown passes **and** the score has dropped below `T − 10` in between (hysteresis).
- **Quiet hours:** notifications respect the user's quiet hours (default 22:00–07:00 in their timezone) except "post time is within 2 hours", which always sends.
- **Expiry:** an alert ends when its post is sent, deleted, rescheduled past the alert's end, or at the set end time. A trigger can't fire after the post's due time.

### 7.2 Actions

| Action                                  | v1       | What it does                                                                                                                                                   | Notes                                       |
| --------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **Email me**                            | ✅       | "‘autumn knitwear’ is trending in the UK now (score 78). Your post is due Fri 18:00. Consider posting now." With **Open in Buffer** and **View alert** buttons | Needs an email provider (§10)               |
| **In-app notification**                 | ✅       | A bell in the top bar with unread count; the same message                                                                                                      | Always on with any trigger                  |
| **Suggest a new time**                  | ✅       | Works out the best slot inside the trend's likely window (from the forecast's best slots and the trend's start time) and includes it in the message            | Read-only: the user moves it in Buffer      |
| **Draft a trend tie-in caption**        | ✅       | Runs caption ideas with the firing trend as the tie-in and attaches the best one                                                                               | Uses the caption pipeline (Haiku when live) |
| **Hold warning**                        | ✅       | Falling or sensitivity trigger: "a sensitive story is trending around ‘floods’ in the UK; consider holding this post"                                          | Jev sensitivity flag on matched trends/news |
| **Webhook / Slack / Teams**             | v2       | POST a signed JSON payload, or post to a Slack/Teams channel                                                                                                   | Signed with a per-user secret               |
| **Web push / WhatsApp / SMS**           | v2       | Faster than email on phones; WhatsApp matters for Nigerian users                                                                                               | Each needs a provider and consent           |
| **Calendar reminder**                   | v2       | Adds an .ics event for the suggested time                                                                                                                      | No provider needed                          |
| **Post now** / **Reschedule in Buffer** | ⛔ gated | Change the post in Buffer automatically                                                                                                                        | **Breaks the read-only rule.** See below    |

**Automatic posting and rescheduling.** Forecast is read-only by design: CLAUDE.md requires every Buffer GraphQL `mutation` to throw (with a test proving it), sign-in asks for `account:read posts:read offline_access` only, and the privacy policy and terms promise users Forecast can't change anything. Doing this would need, in order:

1. A product decision to drop the read-only principle (or allow one narrow, opt-in write path).
2. Buffer scopes that allow writing posts, and re-consent from every user who opts in.
3. An allow-list entry for exactly one mutation (`updatePost` due time or "share now"), with the guard changed from "any mutation throws" to "only allow-listed mutations, only from the alerts worker, only for posts with an opted-in alert".
4. Confirmation UX: actions that change a post require a one-tap confirmation from the email or notification by default ("Reschedule to 14:00? Confirm"), with fully automatic as a separate, explicit opt-in.
5. Updated privacy policy and terms (bufferforecast.live) and README.

Until then, v1 delivers the same outcome with one click: the message carries the suggested time and an **Open in Buffer** link.

## 8. Cost and rate limits

| Item                                      | Per check                                                                 | Budget                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Stored trends (Google, X), news, holidays | Database reads only                                                       | —                                                                                             |
| DataForSEO keyword interest               | Up to 9 keywords × countries, only on cache miss (1 h TTL)                | Cap 300 lookups per user per day; beyond that, the signal drops out and the breakdown says so |
| Embeddings (BGE-M3)                       | Keywords embedded once per alert edit; trends already embedded and cached | —                                                                                             |
| Jev sensitivity flags                     | Only on checks where a matched trend or headline is new                   | ≤ 1 call per check                                                                            |
| Haiku                                     | Only when a trigger runs "Draft a tie-in caption"                         | Counts toward the caption-ideas daily cap                                                     |
| Email                                     | Per trigger fired                                                         | Cap 20 alert emails per user per day                                                          |

Limits: **10 active alerts per user**, **9 keywords per alert**, **3 triggers per alert**, check interval **≥ 15 minutes**.

## 9. Data model (migration `00NN_alerts`)

```text
alerts
  id uuid pk · user_id → user (cascade) · post_id → posts (cascade)
  status text: active | paused | ended  · ended_reason text null
  interval_minutes int (15–240, default 30)
  countries text[] (1–5) · sources text[]
  ends_at timestamptz null (null = when the post goes out)
  last_checked_at, next_check_at timestamptz · last_score int null
  created_at, updated_at
  unique (post_id) where status <> 'ended'      -- one live alert per post

alert_keywords
  id uuid pk · alert_id → alerts (cascade)
  rank smallint (1–9) · keyword text · normalized text
  origin text: hashtag | topic | phrase | user
  embedding vector(1024) null
  unique (alert_id, rank) deferrable · unique (alert_id, normalized)

alert_triggers
  id uuid pk · alert_id → alerts (cascade)
  direction text: rising | falling · threshold smallint (0–99)
  consecutive smallint (1–3, default 2)
  repeat_after_minutes int null (null = once)
  actions jsonb  -- [{ "type": "email" } , { "type": "suggest_time" }, …]
  last_fired_at timestamptz null · armed boolean default true

alert_checks            -- TimescaleDB hypertable on checked_at, 90-day retention
  alert_id · checked_at · score smallint
  breakdown jsonb       -- per keyword/country: raw + percentile per signal, top contributors
  sources_used text[] · sensitive boolean
  primary key (alert_id, checked_at)

alert_events            -- the activity feed
  id uuid pk · alert_id → alerts (cascade) · user_id → user (cascade)
  at timestamptz · kind text: created | edited | paused | resumed | checked | fired | notified | failed | ended
  data jsonb · trigger_id null · check_at null

notifications           -- in-app and delivery log
  id uuid pk · user_id → user (cascade) · alert_id null · channel text: in_app | email | …
  title, body text · link text · read_at null
  delivery_status text: queued | sent | delivered | bounced | failed · provider_id text null
  created_at
```

Everything references `user.id` (directly or through a parent) with `ON DELETE CASCADE`, so account deletion keeps working. `alert_checks` only stores scores and keyword-level data, no post text.

## 10. Architecture

### Jobs

| Queue          | Consumer                                                                  | Trigger                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alert-check`  | worker (Node) for reads and the score; ML (Python) for embeddings and Jev | A BullMQ job scheduler per active alert, `every: interval_minutes`, reconciled every minute (like `buffer-sync`): created on activate, removed on pause/end |
| `alert-action` | worker                                                                    | One job per fired trigger and action; idempotent by `(trigger_id, check_at, action)`                                                                        |
| `notify`       | worker                                                                    | Sends email through the provider; records delivery status (provider webhook → `notifications.delivery_status`)                                              |

**Check flow:** load the alert, its keywords and the post → stop if the post was sent, deleted or rescheduled past the end → gather signals (stored trends and news; keyword interest from the Redis cache, else queue `trends-keyword` and use what's cached) → ask the ML worker to score the keyword–trend similarities (embeddings cached) → percentiles → score → write `alert_checks` and an event if the score moved by 10 or more → evaluate triggers → queue actions.

Keyword–trend similarity runs in the ML service (`reason: "alert"` on a new `alert-score` queue) because embeddings live there; the rest of the check stays in the Node worker so no LLM call blocks it.

### API (`apps/api`)

| Method | Path                                                  | Purpose                                                                                                     |
| ------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| GET    | `/api/posts/:id/alert-suggestions`                    | Hashtags, topics and phrases, each with "trending now"                                                      |
| GET    | `/api/posts/:id/alert`                                | The post's alert with keywords, triggers, latest check                                                      |
| POST   | `/api/posts/:id/alert`                                | Create (keywords 1–9 in rank order, interval, countries, sources, triggers)                                 |
| PUT    | `/api/alerts/:id`                                     | Edit (re-embeds keywords if they changed)                                                                   |
| POST   | `/api/alerts/:id/pause` · `/resume`                   |                                                                                                             |
| DELETE | `/api/alerts/:id`                                     |                                                                                                             |
| GET    | `/api/alerts`                                         | Account list (Posts badges come from `/api/posts`, which adds `alert: { status, score, firedAt }` per post) |
| GET    | `/api/alerts/:id/checks?from=&to=`                    | Score series for the chart                                                                                  |
| GET    | `/api/alerts/:id/events?kind=&cursor=`                | Activity feed, paged                                                                                        |
| GET    | `/api/notifications` · POST `/api/notifications/read` | Bell                                                                                                        |
| POST   | `/api/webhooks/email`                                 | Provider delivery events (signed)                                                                           |

All payloads are zod schemas in `packages/shared/src/alerts.ts`, mirrored in Python where the ML worker reads them.

### Front end (`apps/web`)

- `components/alerts/CreateAlertDialog.tsx` (stepper), `KeywordList.tsx` (dnd-kit sortable), `TriggerEditor.tsx`, `AlertPill.tsx`, `AlertHistory.tsx`, `NotificationBell.tsx`.
- New dependency: **`@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`** (requested by product; approve per CLAUDE.md's dependency rule).
- Posts card pill and filter; post page **Alerts** tab and **Create alert** button; `/alerts` page.

### Email

- **Provider:** to choose (Resend, Postmark or Amazon SES), with a verified sending domain (`alerts@bufferforecast.live`, SPF/DKIM/DMARC on Cloudflare DNS). Adds `EMAIL_API_KEY` and `EMAIL_FROM` to api and worker.
- Templates in the Surge design (plain HTML + text), with a one-click unsubscribe per alert and a link to notification settings.
- The privacy policy gets the provider as a processor and describes alert emails.

## 11. Privacy, security and abuse

- Alerts only process the user's own post text (already stored) and public trend data.
- Webhook secrets are encrypted at rest (`ENCRYPTION_KEY`, as for audience tokens).
- Email: only to the account's verified email address (from Buffer sign-in); no arbitrary recipients in v1.
- Rate limits in §8 apply per user; the API rejects intervals under 15 minutes.
- Settings → Notifications: email on/off, quiet hours, daily digest instead of instant (v2).

## 12. Acceptance criteria

1. On a scheduled post, **Create alert** opens the modal with the post's hashtags and topics as suggestions; a user can add keywords, reorder them by drag and by keyboard, and can't add a 10th.
2. Saving creates the alert, runs a first check within a minute, and shows the score on the post page and as a pill on the Posts card.
3. Checks run at the chosen interval (± 1 minute) until the post is sent, deleted or the alert ends; pausing stops them, resuming restarts them.
4. Each check's score is 0–99 with a breakdown by keyword, country and source; turning a source off removes it from the breakdown and re-weights the rest.
5. A rising trigger at 70 with 2 consecutive checks fires exactly once when the score goes 72, 75 (once mode); an email and an in-app notification arrive with the trend, the score, the suggested time and Open in Buffer.
6. The history shows the score chart with thresholds and fire markers, and the activity feed lists checks, fires, emails (with delivery status), edits and the end.
7. No Buffer mutation is sent anywhere; the allow-list test still passes.
8. Deleting the account deletes all alerts, checks, events and notifications.
9. With no DataForSEO, X or LLM keys, alerts still work on Google trends and news, and say which sources were used.

## 13. Milestones

| #          | Build                                                                       | Done when                                                                |
| ---------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A1         | Schema + migration, shared schemas, API CRUD, suggestions endpoint          | Create/edit/pause/delete via API; tests for limits and ownership         |
| A2         | Create Alert modal with dnd-kit keyword list and triggers; Posts pill       | Criteria 1–2 (with a stub score); Playwright drags and keyboard-reorders |
| A3         | `alert-check` scheduler, signals, ML similarity, percentiles, score         | Criteria 3–4 against fixtures; scores stable for recorded data           |
| A4         | Triggers, in-app notifications, email provider, `notify` queue              | Criterion 5 with the provider mocked (MSW)                               |
| A5         | Alert history tab, `/alerts` page, activity feed                            | Criterion 6                                                              |
| A6         | Backtest of the score; Alerts section on `/accuracy`; privacy policy update | Precision/recall reported; legal pages updated                           |
| A7 (gated) | Auto-post / reschedule                                                      | Only after the §7.2 decision                                             |

## 14. Testing

- Vitest: limits, ranking, trigger debounce/hysteresis/cooldown/quiet hours (table tests), percentile cold start, account deletion cascade.
- Recorded fixtures for DataForSEO, GDELT and the email provider (MSW); no live keys in tests.
- pytest: keyword–trend similarity and Jev sensitivity on fixtures.
- Playwright: create an alert (drag and keyboard), see the pill, open the history, receive an in-app notification from a seeded check.

## 15. Open questions

1. **Keyword ranks:** the request says "0–9" with a maximum of 9. This spec uses ranks 1–9 (1 = most important). Should rank 0 exist (e.g. a "must match" keyword that gates the alert)?
2. **Read-only:** is automatic posting/rescheduling in scope at all? If yes, we need the §7.2 decision and Buffer write scopes.
3. **Email provider:** Resend, Postmark or SES? (cost, deliverability in Nigeria, webhook support)
4. **Default threshold and debounce:** 70 and 2 consecutive checks are proposals; confirm, or tune after the A6 backtest.
5. **Plan limits:** 10 active alerts per user during the beta; what should paid plans allow?
6. **Check interval floor:** 15 minutes is proposed. Faster checks need fresher sources (X more often than every 3 hours costs more per read).
