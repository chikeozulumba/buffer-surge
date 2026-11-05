import { type Db, schema } from "@surge/db";
import {
  type ForecastView,
  forecastMethod,
  type PostForecastResponse,
  type PrePublishCheck,
  statusGroup,
} from "@surge/shared";
import { and, asc, desc, eq, gte } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { shownForecast } from "../forecast-select.ts";
import { recheckOf as recheckSettingsOf } from "./preferences.ts";

const { posts, forecasts, postMetricsDaily, trends, trendSeries } = schema;

/** How far back the trend momentum lines go. */
const MOMENTUM_WINDOW_MS = 72 * 3_600_000;

/** Sent posts are forecast for their first 7 days only. */
const SENT_WINDOW_MS = 7 * 24 * 3_600_000;

type ForecastRow = typeof forecasts.$inferSelect;

const llmMode = z.enum(["live", "partial", "offline"]).catch("offline");

function toView(f: ForecastRow, currentHash: string | null): ForecastView {
  return {
    id: f.id,
    createdAt: f.createdAt.toISOString(),
    reason: f.reason,
    method: forecastMethod.catch("service-prior").parse(f.method),
    modelVersion: f.modelVersion,
    targetMetric: f.targetMetric,
    days: f.days,
    drivers: f.drivers,
    explanation: f.explanation,
    topics: f.topics,
    sensitive: f.sensitive,
    sensitiveReason: f.sensitiveReason,
    trendRelevance: f.trendRelevance,
    matchedTrends: f.matchedTrends.map(({ term, country, score }) => ({ term, country, score })),
    countryMatches: f.countryMatches,
    countryScores: f.countryScores,
    horizonDays: f.horizonDays,
    sources: f.sources.filter((x): x is "google_trends" | "channel_history" | "x" =>
      ["google_trends", "channel_history", "x"].includes(x),
    ),
    requestedBy: f.requestedBy === "user" ? "user" : "system",
    bestSlots: f.bestSlots.map((b) => ({ ...b, basis: b.basis ?? "typical" })),
    llmMode: llmMode.parse(f.llmMode),
    current: currentHash === null || f.contentHash === currentHash,
  };
}

const day7 = (f: ForecastRow) => f.days.at(-1)?.p50 ?? 0;

/** What the pre-publish re-check found, against the forecast before it. */
function recheckOf(check: ForecastRow, before: ForecastRow | undefined): PrePublishCheck {
  const had = new Set(before?.matchedTrends.map((t) => t.term) ?? []);
  return {
    checkedAt: check.createdAt.toISOString(),
    dueAt: check.dueAt?.toISOString() ?? null,
    sensitive: check.sensitive,
    sensitiveReason: check.sensitiveReason,
    newlySensitive: check.sensitive && !before?.sensitive,
    p50Change: before && day7(before) > 0 ? day7(check) / day7(before) - 1 : null,
    newTrends: check.matchedTrends.map((t) => t.term).filter((t) => !had.has(t)),
  };
}

/** A post's forecast, its actuals so far, and its pre-publish re-check. */
export function forecastRoutes(db: Db, now: () => Date = () => new Date()) {
  const app = new Hono<AppEnv>();

  app.get("/posts/:id/forecast", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const [post] = await db
      .select({
        id: posts.id,
        status: posts.status,
        contentHash: posts.contentHash,
        dueAt: posts.dueAt,
        sentAt: posts.sentAt,
        deletedAt: posts.deletedAt,
      })
      .from(posts)
      .where(and(eq(posts.id, id.data), eq(posts.userId, c.var.user.id)));
    if (!post) return c.json({ error: "not found" }, 404);

    const all = (
      await db
        .select()
        .from(forecasts)
        .where(eq(forecasts.postId, post.id))
        .orderBy(desc(forecasts.createdAt))
        .limit(100)
    ).reverse(); // oldest first
    // The default forecasts drive the cards, actuals and checks; the user's own
    // (other timelines and sources) are listed alongside.
    const history = all.filter((f) => f.requestedBy !== "user");
    const [prefs] = await db
      .select()
      .from(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, c.var.user.id));
    const recheckSettings = recheckSettingsOf(prefs);
    const latest = history.at(-1);
    const group = statusGroup(post.status);
    const sent = group === "sent" && post.sentAt !== null;

    // For a sent post, compare actuals with what Surge said before it went out.
    const sentAt = post.sentAt;
    const shown = shownForecast(history, sent ? sentAt : null);

    const t = now().getTime();
    const forecastable =
      !post.deletedAt &&
      (group === "draft" ||
        group === "scheduled" ||
        (sent && sentAt !== null && t - sentAt.getTime() < SENT_WINDOW_MS));
    const pending = forecastable && (sent ? !shown : latest?.contentHash !== post.contentHash);

    const actual = shown
      ? await db
          .select({
            day: postMetricsDaily.day,
            value: postMetricsDaily.value,
            capturedAt: postMetricsDaily.capturedAt,
          })
          .from(postMetricsDaily)
          .where(
            and(
              eq(postMetricsDaily.postId, post.id),
              eq(postMetricsDaily.metric, shown.targetMetric),
            ),
          )
          .orderBy(asc(postMetricsDaily.day))
      : [];

    // The latest re-check for the post's current due time.
    const checkIndex = history.findLastIndex(
      (f) =>
        f.reason === "pre-publish-recheck" &&
        f.dueAt?.getTime() === (post.dueAt?.getTime() ?? Number.NaN),
    );
    const check = checkIndex >= 0 ? history[checkIndex] : undefined;
    const recheckTime =
      post.dueAt && recheckSettings.enabled
        ? post.dueAt.getTime() - recheckSettings.leadMinutes * 60_000
        : null;

    // Search traffic for the post's top matched trends (RSS approximate searches).
    const matched = (shown?.matchedTrends ?? []).slice(0, 2);
    const trendMomentum = await Promise.all(
      matched.map(async (m) => {
        const [trend] = z.uuid().safeParse(m.trendId).success
          ? await db
              .select({ normalized: trends.normalizedTerm })
              .from(trends)
              .where(eq(trends.id, m.trendId))
          : [];
        const points = trend
          ? await db
              .select({ ts: trendSeries.ts, value: trendSeries.value })
              .from(trendSeries)
              .where(
                and(
                  eq(trendSeries.source, "google_rss"),
                  eq(trendSeries.country, m.country),
                  eq(trendSeries.normalizedTerm, trend.normalized),
                  gte(trendSeries.ts, new Date(t - MOMENTUM_WINDOW_MS)),
                ),
              )
              .orderBy(asc(trendSeries.ts))
          : [];
        return {
          term: m.term,
          country: m.country,
          points: points.map((p) => ({ ts: p.ts.toISOString(), value: p.value })),
        };
      }),
    );

    const body: PostForecastResponse = {
      forecast: shown ? toView(shown, sent ? null : post.contentHash) : null,
      forecasts: [...all].reverse().map((f) => toView(f, sent ? null : post.contentHash)),
      pending,
      actual: actual.map((a) => ({ ...a, capturedAt: a.capturedAt.toISOString() })),
      recheck: check ? recheckOf(check, history[checkIndex - 1]) : null,
      recheckAt:
        post.status === "scheduled" && !check && recheckTime !== null && recheckTime > t
          ? new Date(recheckTime).toISOString()
          : null,
      revisions: history.map((f) => ({
        at: f.createdAt.toISOString(),
        p50: day7(f),
        reason: f.reason,
      })),
      trendMomentum,
    };
    return c.json(body);
  });

  return app;
}
