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

Sign in with Buffer, pick up to five countries your audience is in, and every draft, scheduled and sent post gets a 7-day reach forecast: the most likely figure and the most it's likely to reach, from quantile models trained on your own channel's history (with network-wide priors for new channels). Each post is checked against what people in those countries are searching for and talking about (Google Trends, X, Google News, GDELT, Wikipedia, YouTube, Mastodon and public holidays). Forecast suggests better local posting times and caption rewrites, each with its own forecast. It re-checks scheduled posts shortly before they publish and alerts you to a sensitive moment or a drop. Once a post is out, it shows the result against the forecast. A Channels view splits a multi-channel post's expected reach across networks, with X's own trend signal taken out so X isn't unfairly favoured.

It's built for creators, small teams and social managers who post to several networks and countries from Buffer.

Buffer API surface: OAuth 2.0 authorization code with PKCE and `offline_access`, with refreshes serialized per account because refresh tokens are single-use. It uses the GraphQL `account`, `organizations`, `channels` and `posts` queries (drafts, scheduled and sent, paginated). Post results come from `SentPostMetrics`, read with the user's own personal API key, since Buffer serves metrics only to personal keys. Forecast is read-only by construction: an allow-listed client that throws on any mutation, an identifying User-Agent, and a sync that paces itself on Buffer's 15-minute, daily and monthly rate-limit headers, with jittered `Retry-After` backoff.

Next steps: native results from more networks, team workspaces, a weekly planning digest, and per-network calibration as results accumulate.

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
