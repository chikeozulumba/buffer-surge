import { type Db, schema } from "@surge/db";
import {
  buildChannelBreakdown,
  type ChannelBreakdown,
  composedKey,
  MIN_BASELINE_POSTS,
  median,
  type SiblingInput,
} from "@surge/shared";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { shownForecast } from "../forecast-select.ts";

const { posts, bufferChannels, forecasts, postMetricsDaily, trends } = schema;

/** How many of a channel's recent sent posts set its usual result. */
const BASELINE_POSTS = 30;
/** The day a forecast's headline figure is for. */
const HEADLINE_DAY = 7;

type PostRow = typeof posts.$inferSelect;
const keyOf = (p: PostRow) =>
  composedKey({ text: p.text, sentAt: p.sentAt, dueAt: p.dueAt, createdAt: p.bufferCreatedAt });

/** A post's channel breakdown: its siblings' forecasts, shares and ratings. */
export function postChannelRoutes(db: Db) {
  const app = new Hono<AppEnv>();

  app.get("/posts/:id/channels", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const userId = c.var.user.id;
    const [post] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, id.data), eq(posts.userId, userId)));
    if (!post) return c.json({ error: "not found" }, 404);

    // The same post on the user's other channels: the posts list's grouping
    // (same text, same minute), one post per channel.
    const key = keyOf(post);
    const sameText = await db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.userId, userId),
          ne(posts.channelId, post.channelId),
          isNull(posts.deletedAt),
          eq(sql`trim(${posts.text})`, post.text.trim()),
        ),
      );
    const byChannel = new Map<string, PostRow>();
    for (const p of sameText) {
      if (keyOf(p) === key && !byChannel.has(p.channelId)) byChannel.set(p.channelId, p);
    }
    const group = [post, ...byChannel.values()];
    const postIds = group.map((p) => p.id);
    const channelIds = group.map((p) => p.channelId);

    const channels = new Map(
      (
        await db
          .select({
            id: bufferChannels.id,
            name: bufferChannels.name,
            displayName: bufferChannels.displayName,
          })
          .from(bufferChannels)
          .where(inArray(bufferChannels.id, channelIds))
      ).map((ch) => [ch.id, ch.displayName || ch.name]),
    );

    // Each post's shown forecast (the default ones, as on the post page).
    const rows = await db
      .select()
      .from(forecasts)
      .where(and(inArray(forecasts.postId, postIds), eq(forecasts.requestedBy, "system")))
      .orderBy(asc(forecasts.createdAt));
    const shown = new Map(
      group.map((p) => [
        p.id,
        shownForecast(
          rows.filter((f) => f.postId === p.id),
          p.sentAt,
        ),
      ]),
    );

    // Where each matched trend came from (Google, X…).
    const trendIds = [...shown.values()].flatMap(
      (f) => f?.matchedTrends.map((t) => t.trendId) ?? [],
    );
    const sourceOf = new Map(
      trendIds.length
        ? (
            await db
              .select({ id: trends.id, source: trends.source })
              .from(trends)
              .where(inArray(trends.id, [...new Set(trendIds)]))
          ).map((t) => [t.id, t.source])
        : [],
    );

    // Each channel's usual day-7 result for its forecast's metric.
    const usualOf = async (channelId: string, metric: string): Promise<number | null> => {
      const values = await db
        .select({ value: postMetricsDaily.value })
        .from(postMetricsDaily)
        .innerJoin(posts, eq(posts.id, postMetricsDaily.postId))
        .where(
          and(
            eq(posts.channelId, channelId),
            eq(postMetricsDaily.userId, userId),
            eq(postMetricsDaily.metric, metric),
            eq(postMetricsDaily.day, HEADLINE_DAY),
            isNull(posts.deletedAt),
          ),
        )
        .orderBy(desc(posts.sentAt))
        .limit(BASELINE_POSTS);
      return values.length >= MIN_BASELINE_POSTS ? median(values.map((v) => v.value)) : null;
    };

    const siblings: SiblingInput[] = await Promise.all(
      group.map(async (p) => {
        const f = shown.get(p.id);
        const day = f?.days.find((d) => d.day === HEADLINE_DAY) ?? f?.days.at(-1);
        return {
          postId: p.id,
          service: p.service,
          channelName: channels.get(p.channelId) ?? p.service,
          status: p.status,
          current: p.id === post.id,
          forecast:
            f && day
              ? {
                  metric: f.targetMetric,
                  p50: day.p50,
                  sources: f.sources,
                  trendEffect: f.drivers.find((d) => d.feature === "trend")?.effect ?? 0,
                  matched: f.matchedTrends.map((t) => ({
                    source: sourceOf.get(t.trendId) ?? "google_trends",
                    score: t.score,
                  })),
                }
              : null,
          usual: f ? await usualOf(p.channelId, f.targetMetric) : null,
        };
      }),
    );

    return c.json(buildChannelBreakdown(siblings) satisfies ChannelBreakdown);
  });

  return app;
}
