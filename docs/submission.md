# Buffer Commit submission: Forecast

Deadline: **13 November 2026, 11:59 pm PT**. Judging runs 16–20 November; the app must stay live until then.

## Form fields

| Field                                     | Value                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| Project name                              | Forecast                                                                    |
| Public link                               | https://postforecast.xyz (app: https://app.postforecast.xyz)                |
| Buffer API app client ID                  | `E0MZEJjcJ_XhC3G_0xqdOjdau1OBVUQyTLArGj6A00A`                               |
| Demo video (≤ 2 min)                      | _link once recorded (YouTube unlisted or Loom)_                             |
| Entrant legal name                        | _your full legal name_                                                      |
| Email                                     | _the email on the Buffer account you registered with_                       |
| Social handles                            | _for credit_                                                                |
| Build-in-public links (optional, up to 5) | _any posts you shared while building_                                       |
| New work                                  | All of it: the project started on 3 November 2026, inside the build window. |

## Written summary (about 300 words)

**Forecast: know how a post will do before it goes out**

Social teams plan in Buffer, then find out a week later whether a post worked, after the trend has moved and the slot has passed. Analytics only look backwards. Forecast moves that answer to before you publish.

Sign in with Buffer, pick up to five countries your audience is in, and every draft, scheduled and sent post gets a 7-day reach forecast: the most likely figure and the most it's likely to reach, from quantile models trained on your own channel's history (with network-wide priors for new channels). Each post is checked against what people in target countries are searching for and talking about (Google Trends, X, Google News, GDELT, Wikipedia, YouTube, Mastodon and public holidays). Forecast suggests better local posting times and caption rewrites, each with its own forecast. It re-checks scheduled posts shortly before they publish and alerts you to a sensitive moment or a drop. Once a post is out, it shows the result against the forecast. A Channels view splits a multi-channel post's expected reach across networks, with X's own trend signal taken out so X isn't unfairly favoured.

It's built for creators, small teams and social managers who post to several networks and countries from Buffer.

Under the hood, LightGBM quantile models make the numbers, with SHAP explaining them. BGE-M3 embeddings match posts to trends. Claude Haiku 5.5 extracts topics and writes explanations and caption ideas. Jev flags sensitive moments and scores trend relevance.

Buffer API surface: OAuth 2.0 authorization code with PKCE and `offline_access`, with refreshes serialized per account because refresh tokens are single-use. It uses the GraphQL `account`, `organizations`, `channels` and `posts` queries (drafts, scheduled and sent, paginated). Post results come from `SentPostMetrics`, read with the user's own personal API key, since Buffer serves metrics only to personal keys. Forecast is read-only by construction: an allow-listed client that throws on any mutation, an identifying User-Agent, and a sync that paces itself on Buffer's 15-minute, daily and monthly rate-limit headers, with jittered `Retry-After` backoff.

Next steps: native results from more networks, team workspaces, a weekly planning digest, and per-network calibration as results accumulate.

## Models and what each contributes to a forecast

Each post runs through one pipeline (`services/ml/surge_ml/pipeline.py`): topics → embeddings and trend matching → flags → features → reach model → drivers → explanation. Only the reach model sets the numbers. Language models supply inputs and words, never the forecast figure itself, and if any LLM call fails the forecast still goes out using rule-based fallbacks.

| Model                                         | Where it runs                     | What it contributes to the forecast                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **LightGBM quantile regression** (24 models)  | ml service on Railway, CPU        | **The forecast itself.** One model per day (0–7) per quantile (P10, P50, P90) predicts cumulative reach, learned as the lift or drop from the channel's usual curve. Features: caption shape, media, local hour and weekday, channel history, trend relevance and the sensitive flag. Sorted so the band never crosses or falls.                                          |
| **Split-conformal calibration**               | at training                       | Widens the P10–P90 band per day on held-out recent posts so it covers about 80% of real outcomes.                                                                                                                                                                                                                                                                         |
| **Baselines and priors** (statistical)        | ml service                        | Cold start. Until a LightGBM model passes the release gate (training needs 60 posts with results across all accounts), the channel's own recent P10/P50/P90 (from 3 posts with results) or network-wide priors stand in, adjusted for the post's content, media, timing, trend fit and sensitivity, capped at about ±35%. They are also the naive bar LightGBM must beat. |
| **SHAP** (TreeExplainer)                      | ml service                        | The **drivers**: how much each factor (time, media, hashtags, trend fit, history…) moved the day-7 median, shown as a multiplier.                                                                                                                                                                                                                                         |
| **BGE-M3** embeddings (sentence-transformers) | ml service, self-hosted           | **Trend fit.** Embeds the post, its topics and every live trend, then uses cosine similarity to find the closest trend per country. This drives the country map, "matched trend" and the trend-fit score.                                                                                                                                                                 |
| **Jev** (`typesafe/jev-1.13`, OpenRouter)     | Decisions API: typed questions in | **Two forecast inputs.** _Trend relevance_ (0–4 scale) is a model feature and adds up to about +13% in the baselines. _Sensitive moment_ (yes/no plus kind: tragedy, disaster, conflict, loss) cuts the forecast by about 14% and raises the warning flag.                                                                                                                |
| **Claude Haiku 5.5** (`claude-haiku-5-5`)     | Anthropic API                     | **Language around the numbers.** Extracts the post's topics (fed to the embeddings), writes the short plain-English explanation of each forecast, drafts caption rewrites (each rewrite then gets its own LightGBM/baseline forecast), and writes the per-country "how it could land" note.                                                                               |

**Release gate.** Every Sunday a new LightGBM model is backtested on a time split. It's promoted only if it beats the naive channel baseline on pinball loss with P10–P90 coverage near 80%; otherwise the previous model or the baselines keep serving. Every forecast records the method and model version that produced it.

## Demo video script (1:55)

Record against the live app with your own Buffer account. Before recording, have 3–4 drafts or scheduled posts in Buffer, at least one sent to two or more channels, and your personal API key added in Settings → Integrations.

| Time      | Screen                                                                                              | Voiceover                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:08 | postforecast.xyz, the hero types its captions                                                       | "You find out how a post did a week after it went out. Forecast tells you before."                                                              |
| 0:08–0:22 | Click **Sign in with Buffer**, Buffer's consent screen, back on Welcome, pick countries             | "Sign in with Buffer, read-only. Pick the countries your audience is in."                                                                       |
| 0:22–0:40 | In Buffer, schedule a new post. In Forecast, click **Sync now**; the post appears with its forecast | "That's a post I just scheduled in Buffer, read live through the API, and already forecast."                                                    |
| 0:40–1:00 | Post page: 7-day forecast and range, drivers, trend fit by country, the map                         | "Seven days of reach with a range, what's driving it, and how it fits what's trending in each country."                                         |
| 1:00–1:15 | Recommendations: better time, caption ideas with their forecasts                                    | "A better slot in local time, and caption rewrites, each forecast against mine."                                                                |
| 1:15–1:30 | Channels tab: the doughnut, then untick **Leave out the lift from X trends**                        | "The same post across my channels. X trends would favour X, so Forecast takes that out to compare fairly."                                      |
| 1:30–1:45 | A sent post: forecast against actual; the pre-publish check strip                                   | "With my Buffer API key, results come in: here's the forecast against what happened. And before a scheduled post goes out, it's checked again." |
| 1:45–1:55 | Back to the landing page                                                                            | "Forecast: plan with the numbers before you publish. postforecast.xyz."                                                                         |

## Notes for the judges (if the form has room)

- Sign-in uses Buffer OAuth. A Buffer test account works; the posts list fills from its Buffer queue within a minute, and **Sync now** refreshes it.
- Forecasts work without any post history (network-wide priors). Results, accuracy and channel ratings need the account's own personal API key, because Buffer serves post metrics only to personal keys. The app asks for one with a dismissible notice.
- Forecast never writes to Buffer: every query is allow-listed, and a test proves a mutation throws.

## Before you submit

- [ ] Registered at buffer.com/api/commit/register with the email on your Buffer account.
- [ ] Signed in to app.postforecast.xyz once with your own account, added your Buffer API key, and checked a few posts have forecasts (the video needs them).
- [ ] Optional connections on the new domain: add `https://app.postforecast.xyz/api/integrations/youtube/callback` (Google Cloud) and `https://app.postforecast.xyz/api/integrations/instagram/callback` (Meta) if you want audience connections to work during judging; otherwise they fail for judges.
- [ ] Optional: verify `postforecast.xyz` in Resend so alert emails send (in-app alerts work regardless).
- [ ] Recorded the video (≤ 2:00), uploaded it unlisted, and pasted the link.
- [ ] Keep Railway and Cloudflare running until 20 November. Paid news APIs (NewsData.io, GNews, Event Registry) bill beyond their free tiers during judging; remove their keys from the worker if that's a concern.

## Features

Every feature is read-only towards Buffer: Forecast suggests, and the user makes any change in Buffer.

**Forecasts**

- **7-day reach forecast** for every draft, scheduled and sent post: cumulative most-likely figure (P50) and a P10–P90 range per day, as a chart and a table.
- **Drivers:** what lifts or holds back each forecast (timing, media, hashtags, links, caption length, trend fit, channel history, sensitivity), each as a multiplier.
- **Plain-English explanation** of each forecast, and a label saying what it rests on: typical posts, this channel's results, or the forecasting model.
- **Works from day one:** network-wide priors for new channels, moving to the channel's own baseline and then the trained model as results arrive.
- **Pre-publish re-check:** every scheduled post is forecast again 30 minutes before it goes out, against live trends, showing whether the forecast moved, new trend matches and any new sensitive flag.
- **Forecast vs actual:** once a post is out, its results drawn over the forecast band, with the error against the median and how many days landed in range.
- **Accuracy page** (`/accuracy`): typical error, share of results inside the range (aim about 80%) and bias across the last 180 days, by forecast basis.

**Recommendations**

- **Best times to post:** the top 3 slots over the next 7 days in the channel's local time, each with its expected change against the current time.
- **Caption ideas:** up to three rewrites, each forecast against the original. Rewrites forecast to do worse are dropped unless they avoid a sensitive moment. **Copy caption** to paste into Buffer.
- **Sensitive-moment warning:** flags posts that could read as tone-deaf next to a tragedy, disaster, conflict or loss in the news, with the reason.

**Trends and countries**

- **Trends page:** live trends for up to 10 countries from Google Trends, X, YouTube, Wikipedia and Mastodon, each with an expiry clock, refreshed hourly or on its source's schedule.
- **Target countries:** pick up to five at sign-up. Every forecast is matched against what's trending in each.
- **Trend-fit map:** a world map and list shading each country by how closely the post matches what's trending there.
- **Country analysis:** per country, the post's local publish time (and whether it's night anywhere), public holidays near the post's date, the last 48 hours of political and crisis headlines (GDELT, Google News and others), Google search interest in the post's topic, World Bank country facts, languages spoken, and a "how it could land" note with each factor marked helps, hurts or watch.
- **Compare:** score one post against up to five chosen trends from any country or source.

**Channels and audience**

- **Channels tab:** for a post sent to several channels, each channel's share of expected reach and a strong, typical or weak rating against that channel's usual result, with X's own trend lift taken out so X isn't favoured.
- **Audience insights** (optional): connect an Instagram business account or YouTube channel to see where your own followers are, and lead each country note with them.
- **Benchmarks** (opt-in): how similar posts usually do across Forecast users (platform, content type, time of day), shown only for groups of 20 or more accounts.

**Alerts**

- **Trend alerts on scheduled posts:** pick up to 9 keywords, countries, sources and up to 3 triggers. Forecast scores the trend around the post every 15 minutes to 4 hours and acts when it rises or falls: an in-app notification, an email (with quiet hours), a suggested posting time, or trend-tied caption ideas.
- **Alerts views:** a score chart with fire markers on the post page, `/alerts`, a notification bell, and alert precision on `/accuracy`.

**Account, data and app**

- **Sign in with Buffer** (OAuth with PKCE, read-only scopes). There's no password and no other sign-in method.
- **Automatic sync** of drafts, scheduled and sent posts every 15 minutes, with **Sync now** and a reconnect banner if access is revoked.
- **Post results** via the user's personal Buffer API key (stored encrypted), backfilled 180 days so channels get their own baseline straight away.
- **Exports:** forecasts, results and best slots as CSV or PDF for any date range, channel or status.
- **Guided tour** on first visit, light, dark and pitch-black themes, and a phone layout with a bottom tab bar.
- **Public site** with landing page, data sources, terms and privacy policy at postforecast.xyz.

## Answer: problem, audience, Buffer API, next steps (about 300 words)

> In about 300 words. What problem it solves, who it's for, which parts of the Buffer API it uses, and what you'd build next.

**The problem.** Social teams plan and schedule in Buffer, but only find out whether a post worked a week after it went out, when the trend has moved on and the slot is gone. Analytics look backwards. Forecast answers the question before you publish: every draft, scheduled and sent post gets a 7-day reach forecast with a likely figure and a range, the drivers behind it, and how well it fits what people in your target countries are searching for and talking about right now. It suggests better local posting times and caption rewrites, each with its own forecast. It re-checks scheduled posts 30 minutes before they go out, flags sensitive moments, and once a post is out, shows the result against the forecast.

**Who it's for.** Creators, small teams and social media managers who post to several networks and countries from Buffer and want to plan with numbers rather than guesses.

**The Buffer API.** Sign in with Buffer uses OAuth 2.0 authorization code with PKCE and `offline_access`. Refreshes are serialized per account because refresh tokens are single-use. Forecast reads the GraphQL `account`, `organizations`, `channels` and `posts` queries (drafts, scheduled and sent, paginated) every 15 minutes. Post results come from `SentPostMetrics`, read with the user's own personal API key, since Buffer serves metrics only to personal keys. It's read-only by construction: an allow-listed client throws on any mutation, and a test proves it. It also sends an identifying User-Agent and paces itself on Buffer's rate-limit headers with jittered `Retry-After` backoff.

**What's next.** A weekly planning digest that ranks next week's queue by forecast. Per-network calibration as results accumulate. Team workspaces with shared alerts. Native results from more networks. And, if Buffer ever offers write access, one-click "apply this time" or "use this caption".

## Recommended future features

Ranked by value to users against effort. Each builds on data Forecast already collects, and all stay read-only towards Buffer unless Buffer offers write access.

**Next (small, high value)**

1. **Weekly planning digest.** A Monday email and in-app page that ranks next week's Buffer queue by forecast and flags the weakest posts, slot clashes and gaps on strong days. Uses existing forecasts, best slots and the alert email pipeline.
2. **Queue view with forecasts.** A calendar of scheduled posts, each coloured by its forecast against the channel's usual result, so weak days stand out at a glance. It's a new view over existing data.
3. **"Why it changed" history.** A timeline per post of each forecast revision and its cause (caption edit, reschedule, new trend, sensitive flag), built from `post_changes` and the re-check results already stored.
4. **Per-network calibration report.** Coverage and bias per platform and channel on `/accuracy`, with forecasts automatically widened or shifted where a channel is consistently off. It improves trust as results accumulate.

**Later (medium)**

5. **Competitor and peer benchmark.** Track a few public accounts per niche and show how a post's forecast compares with what similar accounts get. It's already in the release 3 plan, and extends the opt-in benchmarks.
6. **Media kit.** A shareable, read-only page per channel with typical reach, best times, audience countries and forecast accuracy, for creators pitching brands. Also in the release 3 plan.
7. **Content mix insights.** Which topics, formats and caption styles have done best for this channel over 90 days, from post topics, embeddings and results. Answers "what should I post more of?"
8. **Campaign forecasts.** Group posts into a campaign (by tag or date range) and forecast its combined 7-day reach with a range, against a goal the user sets.
9. **Image and video signals.** Score the attached media (faces, text overlay, length, aspect ratio) as model features, since media is often the biggest driver after timing. Needs a vision model, so it's a paid call; ask before adding.
10. **Team workspaces.** Shared views, roles and alert routing for agencies and teams that share Buffer organizations, with comments on a post's forecast.

**Exploratory**

11. **Boost suggestion.** For posts forecast to beat the channel's usual result, suggest boosting and estimate the paid lift. It's in the release 3 plan, and needs ad-platform data.
12. **Forecast-aware caption assistant in the editor.** A browser extension that shows the forecast and caption ideas inside Buffer's composer as you type, so the check happens where the post is written.
13. **Write actions, if Buffer allows them.** One-click "move to this time" or "use this caption" back into Buffer. Today Forecast is read-only by design, and the user makes changes in Buffer.
14. **Slack and Teams alerts.** Send trend alerts and the weekly digest to a team channel as well as email.
15. **Public API and webhooks.** Expose forecasts and alerts so teams can pull them into their own dashboards or reporting.
