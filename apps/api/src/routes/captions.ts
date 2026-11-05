import { type Db, schema } from "@surge/db";
import {
  CAPTION_REQUESTS_PER_DAY,
  type CaptionSet,
  type CaptionsRequestStatus,
  type CaptionsResponse,
  POST_STATUS_GROUPS,
} from "@surge/shared";
import { and, count, desc, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import type { ForecastJobState, RequestForecast } from "./requests.ts";

const UNSENT = new Set<string>([...POST_STATUS_GROUPS.draft, ...POST_STATUS_GROUPS.scheduled]);

/** What the ML worker returns (see services/ml/surge_ml/captions.py). */
const jobResult = z
  .object({ status: z.string(), captionsId: z.string().optional(), reason: z.string().optional() })
  .partial();

const SKIP_MESSAGES: Record<string, string> = {
  missing: "This post is no longer in Buffer.",
  sent: "This post has already gone out, so its caption can't change.",
  "no-forecast": "This post doesn't have a forecast yet. Try again once it does.",
};

export function captionsStatus(job: Awaited<ReturnType<ForecastJobState>>): CaptionsRequestStatus {
  if (!job) return { state: "unknown", captionsId: null, message: null };
  if (job.state === "completed") {
    const r = jobResult.safeParse(job.result);
    const result = r.success ? r.data : {};
    if (result.status === "captions") {
      return { state: "done", captionsId: result.captionsId ?? null, message: null };
    }
    return {
      state: "skipped",
      captionsId: null,
      message: SKIP_MESSAGES[result.reason ?? ""] ?? "The caption service skipped this request.",
    };
  }
  if (job.state === "failed") {
    return {
      state: "failed",
      captionsId: null,
      message: "Couldn't write caption ideas. Try again in a moment.",
    };
  }
  if (job.state === "active") return { state: "running", captionsId: null, message: null };
  return { state: "queued", captionsId: null, message: null };
}

/**
 * Caption ideas for unsent posts: rewrites of the caption, each scored
 * against the original. Made in the background by the ML worker; the user
 * copies the one they like into Buffer (Surge never edits posts).
 */
export function captionRoutes(
  db: Db,
  requestForecast: RequestForecast,
  jobState: ForecastJobState = async () => null,
  now = () => new Date(),
) {
  const app = new Hono<AppEnv>();

  const ownPost = async (id: string, userId: string) => {
    const [post] = await db
      .select({
        id: schema.posts.id,
        status: schema.posts.status,
        contentHash: schema.posts.contentHash,
        deletedAt: schema.posts.deletedAt,
      })
      .from(schema.posts)
      .where(and(eq(schema.posts.id, id), eq(schema.posts.userId, userId)));
    return post ?? null;
  };

  app.get("/posts/:id/captions", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const post = await ownPost(id.data, c.var.user.id);
    if (!post) return c.json({ error: "not found" }, 404);
    const [row] = await db
      .select()
      .from(schema.captionVariants)
      .where(eq(schema.captionVariants.postId, post.id))
      .orderBy(desc(schema.captionVariants.createdAt))
      .limit(1);
    const captions: CaptionSet | null = row
      ? {
          id: row.id,
          createdAt: row.createdAt.toISOString(),
          targetMetric: row.targetMetric,
          original: row.original,
          variants: row.variants,
          basis: row.basis === "model" ? "model" : "typical",
          llmMode: row.llmMode === "live" || row.llmMode === "partial" ? row.llmMode : "offline",
          stale: row.contentHash !== post.contentHash,
        }
      : null;
    const body: CaptionsResponse = { captions };
    return c.json(body);
  });

  app.post("/posts/:id/captions", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const post = await ownPost(id.data, c.var.user.id);
    if (!post || post.deletedAt) return c.json({ error: "not found" }, 404);
    if (!UNSENT.has(post.status)) {
      return c.json({ error: "This post has already gone out, so its caption can't change." }, 409);
    }
    const [forecast] = await db
      .select({ id: schema.forecasts.id })
      .from(schema.forecasts)
      .where(and(eq(schema.forecasts.postId, post.id), eq(schema.forecasts.requestedBy, "system")))
      .limit(1);
    if (!forecast) {
      return c.json({ error: "This post doesn't have a forecast yet." }, 409);
    }
    // Live mode calls paid models: cap requests per user per day.
    const [made] = await db
      .select({ n: count() })
      .from(schema.captionVariants)
      .where(
        and(
          eq(schema.captionVariants.userId, c.var.user.id),
          gt(schema.captionVariants.createdAt, new Date(now().getTime() - 86_400_000)),
        ),
      );
    if ((made?.n ?? 0) >= CAPTION_REQUESTS_PER_DAY) {
      return c.json(
        { error: `You've asked for caption ideas ${CAPTION_REQUESTS_PER_DAY} times today.` },
        429,
      );
    }
    const minute = Math.floor(now().getTime() / 60_000);
    const jobId = `captions-${post.id}-m${minute}`;
    await requestForecast({ postId: post.id, reason: "captions" }, jobId);
    return c.json({ status: "queued", jobId }, 202);
  });

  app.get("/posts/:id/captions/requests/:jobId", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    const jobId = c.req.param("jobId");
    if (!id.success || !jobId.startsWith(`captions-${id.data}-`)) {
      return c.json({ error: "not found" }, 404);
    }
    const post = await ownPost(id.data, c.var.user.id);
    if (!post) return c.json({ error: "not found" }, 404);
    return c.json(captionsStatus(await jobState(jobId)));
  });

  return app;
}
