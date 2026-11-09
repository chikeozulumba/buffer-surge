import { type Db, schema } from "@surge/db";
import { type BenchmarkResponse, benchmarkResponse, contentType, daypart } from "@surge/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";

/**
 * How similar posts did: the closest anonymised group for this post (same
 * platform, metric, content type and posting time, else coarser), and where
 * its 7-day forecast sits in that group's middle half.
 */
export function benchmarkRoutes(db: Db) {
  const app = new Hono<AppEnv>();

  app.get("/posts/:id/benchmark", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const [post] = await db
      .select({
        id: schema.posts.id,
        service: schema.posts.service,
        text: schema.posts.text,
        assets: schema.posts.assets,
        dueAt: schema.posts.dueAt,
        sentAt: schema.posts.sentAt,
        timezone: schema.bufferChannels.timezone,
      })
      .from(schema.posts)
      .innerJoin(schema.bufferChannels, eq(schema.bufferChannels.id, schema.posts.channelId))
      .where(and(eq(schema.posts.id, id.data), eq(schema.posts.userId, c.var.user.id)));
    if (!post) return c.json({ error: "not found" }, 404);
    const [prefs] = await db
      .select({ share: schema.userPreferences.shareBenchmarks })
      .from(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, c.var.user.id));
    const [forecast] = await db
      .select({ metric: schema.forecasts.targetMetric, days: schema.forecasts.days })
      .from(schema.forecasts)
      .where(and(eq(schema.forecasts.postId, post.id), eq(schema.forecasts.requestedBy, "system")))
      .orderBy(desc(schema.forecasts.createdAt))
      .limit(1);
    const sharing = prefs?.share ?? false;
    if (!forecast) return c.json({ sharing, benchmark: null } satisfies BenchmarkResponse);

    const mimes = (Array.isArray(post.assets) ? post.assets : []).flatMap((a) =>
      a && typeof a === "object" && "mimeType" in a && typeof a.mimeType === "string"
        ? [a.mimeType]
        : [],
    );
    const type = contentType(mimes, post.text);
    const at = post.sentAt ?? post.dueAt;
    const part = at ? daypart(at, post.timezone) : null;
    const rows = await db
      .select()
      .from(schema.benchmarks)
      .where(
        and(
          eq(schema.benchmarks.service, post.service),
          eq(schema.benchmarks.metric, forecast.metric),
          inArray(schema.benchmarks.contentType, [type, "any"]),
        ),
      );
    // Most specific first: content type and time, then content type, then the platform.
    const pick =
      (part && rows.find((r) => r.contentType === type && r.daypart === part)) ||
      rows.find((r) => r.contentType === type && r.daypart === "any") ||
      rows.find((r) => r.contentType === "any" && r.daypart === "any");
    if (!pick) return c.json({ sharing, benchmark: null } satisfies BenchmarkResponse);
    const d7 = forecast.days.at(-1)?.p50;
    const body = benchmarkResponse.parse({
      sharing,
      benchmark: {
        service: pick.service,
        metric: pick.metric,
        contentType: pick.contentType,
        daypart: pick.daypart,
        accounts: pick.accounts,
        posts: pick.posts,
        p25: pick.p25,
        p50: pick.p50,
        p75: pick.p75,
        computedAt: pick.computedAt.toISOString(),
        position:
          d7 === undefined ? null : d7 < pick.p25 ? "below" : d7 > pick.p75 ? "above" : "typical",
      },
    });
    return c.json(body);
  });

  return app;
}
