import { type Db, schema } from "@surge/db";
import { createForecastRequest, type ForecastPayload } from "@surge/shared";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";

/** Queue a forecast the user asked for; the job id dedupes double clicks. */
export type RequestForecast = (payload: ForecastPayload, jobId: string) => Promise<void>;

/** Forecasts users ask for on a post: a timeline (1–30 days) and the sources to use. */
export function requestRoutes(db: Db, requestForecast: RequestForecast, now = () => new Date()) {
  const app = new Hono<AppEnv>();

  app.post("/posts/:id/forecasts", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const parsed = createForecastRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid" }, 400);
    }
    const [post] = await db
      .select({ id: schema.posts.id })
      .from(schema.posts)
      .where(
        and(
          eq(schema.posts.id, id.data),
          eq(schema.posts.userId, c.var.user.id),
          isNull(schema.posts.deletedAt),
        ),
      );
    if (!post) return c.json({ error: "not found" }, 404);
    const { horizonDays, sources } = parsed.data;
    const minute = Math.floor(now().getTime() / 60_000);
    const key = [...sources].sort().join("+") || "none";
    await requestForecast(
      { postId: post.id, reason: "user", horizonDays, sources },
      `user-${post.id}-${horizonDays}d-${key}-m${minute}`,
    );
    return c.json({ status: "queued", requestedAt: now().toISOString() }, 202);
  });

  return app;
}
