import { type Db, schema } from "@surge/db";
import {
  ACCURACY_WINDOW_DAYS,
  type AccuracyPost,
  type AccuracyResponse,
  ALERT_ACCURACY_DAYS,
  ALERT_ACCURACY_THRESHOLD,
  type AlertAccuracy,
  forecastMethod,
  forecastVsActual,
  summarizeAccuracy,
} from "@surge/shared";
import { and, asc, eq, gt, gte, inArray, isNull, lte } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";
import { lexicalMatch } from "./alerts.ts";

const DAY_MS = 86_400_000;
/** A sent post's latest total counts as day 7 once it's this old (as in the ML worker). */
const SETTLED_MS = 8 * DAY_MS;

/**
 * GET /api/accuracy: the user's sent posts, each forecast (the last made
 * before it went out; forecasts made afterwards don't count) against its
 * day-7 result, and the totals overall and by method.
 */
export function accuracyRoutes(db: Db, now = () => new Date()) {
  const app = new Hono<AppEnv>();
  const { posts, bufferChannels: channels, forecasts, postMetricsDaily } = schema;

  app.get("/accuracy", async (c) => {
    const at = now();
    const sent = await db
      .select({
        id: posts.id,
        sentAt: posts.sentAt,
        text: posts.text,
        service: posts.service,
        metrics: posts.metrics,
        channelName: channels.name,
        channelDisplay: channels.displayName,
      })
      .from(posts)
      .innerJoin(channels, eq(channels.id, posts.channelId))
      .where(
        and(
          eq(posts.userId, c.var.user.id),
          eq(posts.status, "sent"),
          isNull(posts.deletedAt),
          gte(posts.sentAt, new Date(at.getTime() - ACCURACY_WINDOW_DAYS * DAY_MS)),
        ),
      );
    const ids = sent.map((p) => p.id);
    const fRows: (typeof forecasts.$inferSelect)[] = [];
    const mRows: { postId: string; day: number; metric: string; value: number }[] = [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const [f, m] = await Promise.all([
        db
          .select()
          .from(forecasts)
          .where(and(inArray(forecasts.postId, chunk), eq(forecasts.requestedBy, "system")))
          .orderBy(asc(forecasts.createdAt)),
        db
          .select({
            postId: postMetricsDaily.postId,
            day: postMetricsDaily.day,
            metric: postMetricsDaily.metric,
            value: postMetricsDaily.value,
          })
          .from(postMetricsDaily)
          .where(and(inArray(postMetricsDaily.postId, chunk), eq(postMetricsDaily.day, 7))),
      ]);
      fRows.push(...f);
      mRows.push(...m);
    }

    const compared: AccuracyPost[] = [];
    let pending = 0;
    let unforecast = 0;
    for (const p of sent) {
      if (!p.sentAt) continue;
      const sentAt = p.sentAt;
      // The last forecast made before the post went out: what Forecast predicted blind.
      const shown = fRows.filter((f) => f.postId === p.id && f.createdAt <= sentAt).at(-1);
      const settled = at.getTime() - sentAt.getTime() >= SETTLED_MS;
      if (!shown) {
        if (settled && p.metrics?.length) unforecast++;
        continue;
      }
      const metric = shown.targetMetric;
      const snapshot = mRows.find((m) => m.postId === p.id && m.metric === metric);
      const total = p.metrics?.find((m) => m.name === metric)?.value;
      const actual = snapshot?.value ?? (settled && total !== undefined ? total : null);
      if (actual === null) {
        if (!settled) pending++;
        continue;
      }
      const result = forecastVsActual(shown.days, [
        { day: 7, value: actual, capturedAt: at.toISOString() },
      ]);
      const method = forecastMethod.safeParse(shown.method);
      if (!result || !method.success) continue;
      compared.push({
        postId: p.id,
        channel: p.channelDisplay || p.channelName,
        service: p.service,
        preview: p.text.trim().slice(0, 140),
        sentAt: sentAt.toISOString(),
        method: method.data,
        metric,
        p10: result.forecast.p10,
        p50: result.forecast.p50,
        p90: result.forecast.p90,
        actual,
        error: result.error,
        verdict: result.verdict,
        source: snapshot ? "snapshot" : "settled",
      });
    }
    compared.sort((a, b) => b.sentAt.localeCompare(a.sentAt));
    const body: AccuracyResponse = {
      overall: summarizeAccuracy(compared),
      byMethod: forecastMethod.options.flatMap((method) => {
        const these = compared.filter((p) => p.method === method);
        return these.length ? [{ method, ...summarizeAccuracy(these) }] : [];
      }),
      pending,
      unforecast,
      recent: compared.slice(0, 50),
      alerts: await alertAccuracy(db, c.var.user.id, at),
    };
    return c.json(body);
  });

  return app;
}

const SIX_HOURS = 6 * 3_600_000;

/**
 * Alert scores against what then trended: precision of checks scoring 70+
 * (a keyword trending in the alert's countries within 6 h), and recall of
 * keyword trend appearances (a 70+ check in the 6 h before, or the hour after).
 */
export async function alertAccuracy(
  db: Db,
  userId: string,
  at: Date,
): Promise<AlertAccuracy | null> {
  const since = new Date(at.getTime() - ALERT_ACCURACY_DAYS * DAY_MS);
  const alerts = await db
    .select({ id: schema.alerts.id, countries: schema.alerts.countries })
    .from(schema.alerts)
    .where(eq(schema.alerts.userId, userId));
  if (!alerts.length) return null;
  const ids = alerts.map((a) => a.id);
  const [checks, keywords] = await Promise.all([
    db
      .select({
        alertId: schema.alertChecks.alertId,
        at: schema.alertChecks.checkedAt,
        score: schema.alertChecks.score,
      })
      .from(schema.alertChecks)
      .where(
        and(inArray(schema.alertChecks.alertId, ids), gte(schema.alertChecks.checkedAt, since)),
      ),
    db
      .select({ alertId: schema.alertKeywords.alertId, keyword: schema.alertKeywords.keyword })
      .from(schema.alertKeywords)
      .where(inArray(schema.alertKeywords.alertId, ids)),
  ]);
  if (!checks.length) return null;
  const countries = [...new Set(alerts.flatMap((a) => a.countries))];
  const trends = await db
    .select({
      term: schema.trends.normalizedTerm,
      country: schema.trends.country,
      firstSeenAt: schema.trends.firstSeenAt,
      expiresAt: schema.trends.expiresAt,
    })
    .from(schema.trends)
    .where(
      and(
        inArray(schema.trends.country, countries),
        lte(schema.trends.firstSeenAt, at),
        gt(schema.trends.expiresAt, since),
      ),
    );

  let flagged = 0;
  let hits = 0;
  let appearances = 0;
  let caught = 0;
  for (const a of alerts) {
    const mine = checks
      .filter((c) => c.alertId === a.id)
      .sort((x, y) => x.at.getTime() - y.at.getTime());
    if (!mine.length) continue;
    const words = keywords.filter((k) => k.alertId === a.id).map((k) => k.keyword);
    const matching = trends.filter(
      (t) => a.countries.includes(t.country) && words.some((w) => lexicalMatch(w, [t.term])),
    );
    for (const c of mine) {
      if (c.score < ALERT_ACCURACY_THRESHOLD) continue;
      flagged++;
      const end = c.at.getTime() + SIX_HOURS;
      if (
        matching.some(
          (t) => t.firstSeenAt.getTime() <= end && t.expiresAt.getTime() >= c.at.getTime(),
        )
      ) {
        hits++;
      }
    }
    const first = mine[0]?.at.getTime() ?? 0;
    const last = mine.at(-1)?.at.getTime() ?? 0;
    for (const t of matching) {
      const seen = t.firstSeenAt.getTime();
      if (seen < first || seen > last) continue; // only while the alert watched
      appearances++;
      if (
        mine.some(
          (c) =>
            c.score >= ALERT_ACCURACY_THRESHOLD &&
            c.at.getTime() >= seen - SIX_HOURS &&
            c.at.getTime() <= seen + 3_600_000,
        )
      ) {
        caught++;
      }
    }
  }
  return {
    checks: checks.length,
    flagged,
    precision: flagged ? hits / flagged : null,
    appearances,
    caught,
    recall: appearances ? caught / appearances : null,
  };
}
