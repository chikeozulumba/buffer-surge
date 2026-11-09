import { createHash } from "node:crypto";
import { type Db, schema } from "@surge/db";
import {
  COMPARE_REQUESTS_PER_DAY,
  type Comparison,
  type ComparisonRequestStatus,
  createComparisonRequest,
  MAX_COMPARISON_PREVIEW,
} from "@surge/shared";
import { and, count, desc, eq, gt, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import type { ForecastJobState, RequestForecast } from "./requests.ts";

/** What the ML worker returns (see services/ml/surge_ml/compare.py). */
const jobResult = z
  .object({
    status: z.string(),
    comparisonId: z.string().optional(),
    reason: z.string().optional(),
  })
  .partial();

const SKIP_MESSAGES: Record<string, string> = {
  missing: "This post is no longer in Buffer.",
  "no-forecast": "This post doesn't have a forecast yet. Try again once it does.",
  "no-trends": "Those trends are no longer in Forecast. Pick others.",
};

const JOB_PREFIX = "compare-";
const UUID_LENGTH = 36;

export function comparisonStatus(
  job: Awaited<ReturnType<ForecastJobState>>,
): ComparisonRequestStatus {
  if (!job) return { state: "unknown", comparisonId: null, message: null };
  if (job.state === "completed") {
    const r = jobResult.safeParse(job.result);
    const result = r.success ? r.data : {};
    if (result.status === "compared") {
      return { state: "done", comparisonId: result.comparisonId ?? null, message: null };
    }
    return {
      state: "skipped",
      comparisonId: null,
      message: SKIP_MESSAGES[result.reason ?? ""] ?? "The comparison was skipped.",
    };
  }
  if (job.state === "failed") {
    return {
      state: "failed",
      comparisonId: null,
      message: "Couldn't compare this post. Try again in a moment.",
    };
  }
  if (job.state === "active") return { state: "running", comparisonId: null, message: null };
  return { state: "queued", comparisonId: null, message: null };
}

/**
 * Compare: how one of the user's posts would do riding trends they picked
 * on the Trends page. Scored in the background by the ML worker against the
 * post's own forecast.
 */
export function compareRoutes(
  db: Db,
  requestForecast: RequestForecast,
  jobState: ForecastJobState = async () => null,
  now = () => new Date(),
) {
  const app = new Hono<AppEnv>();
  const c_ = schema.trendComparisons;

  const ownPost = async (id: string, userId: string) => {
    const [post] = await db
      .select({ id: schema.posts.id, deletedAt: schema.posts.deletedAt })
      .from(schema.posts)
      .where(and(eq(schema.posts.id, id), eq(schema.posts.userId, userId)));
    return post ?? null;
  };

  /** Comparisons with their post's preview and whether the post changed since. */
  async function load(where: ReturnType<typeof and>, limit: number): Promise<Comparison[]> {
    const rows = await db
      .select({
        row: c_,
        text: schema.posts.text,
        service: schema.posts.service,
        hash: schema.posts.contentHash,
        channel: schema.bufferChannels.displayName,
        channelName: schema.bufferChannels.name,
      })
      .from(c_)
      .innerJoin(schema.posts, eq(schema.posts.id, c_.postId))
      .innerJoin(schema.bufferChannels, eq(schema.bufferChannels.id, schema.posts.channelId))
      .where(where)
      .orderBy(desc(c_.createdAt))
      .limit(limit);
    return rows.map(({ row, text, service, hash, channel, channelName }) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      post: {
        id: row.postId,
        preview: text.trim().slice(0, MAX_COMPARISON_PREVIEW),
        service,
        channel: channel || channelName,
      },
      targetMetric: row.targetMetric,
      base: row.base,
      combined: row.combined,
      trends: row.trends,
      basis: row.basis === "model" ? "model" : "typical",
      llmMode: row.llmMode === "live" || row.llmMode === "partial" ? row.llmMode : "offline",
      stale: row.contentHash !== hash,
    }));
  }

  app.get("/comparisons", async (c) => {
    const comparisons = await load(eq(c_.userId, c.var.user.id), 10);
    return c.json({ comparisons });
  });

  app.get("/comparisons/:id", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const [comparison] = await load(and(eq(c_.id, id.data), eq(c_.userId, c.var.user.id)), 1);
    if (!comparison) return c.json({ error: "not found" }, 404);
    return c.json({ comparison });
  });

  app.post("/comparisons", async (c) => {
    const body = createComparisonRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "pick a post and 1 to 5 trends" }, 400);
    const { postId, trendIds } = body.data;
    const post = await ownPost(postId, c.var.user.id);
    if (!post || post.deletedAt) return c.json({ error: "not found" }, 404);
    const known = await db
      .select({ id: schema.trends.id })
      .from(schema.trends)
      .where(inArray(schema.trends.id, trendIds));
    if (known.length !== trendIds.length) {
      return c.json({ error: "Some of those trends are no longer in Forecast." }, 409);
    }
    const [forecast] = await db
      .select({ id: schema.forecasts.id })
      .from(schema.forecasts)
      .where(and(eq(schema.forecasts.postId, post.id), eq(schema.forecasts.requestedBy, "system")))
      .limit(1);
    if (!forecast) return c.json({ error: "This post doesn't have a forecast yet." }, 409);
    // Live mode calls Jev for each trend: cap requests per user per day.
    const [made] = await db
      .select({ n: count() })
      .from(c_)
      .where(
        and(eq(c_.userId, c.var.user.id), gt(c_.createdAt, new Date(now().getTime() - 86_400_000))),
      );
    if ((made?.n ?? 0) >= COMPARE_REQUESTS_PER_DAY) {
      return c.json({ error: `You've run ${COMPARE_REQUESTS_PER_DAY} comparisons today.` }, 429);
    }
    // One job per post, set of trends and minute, however often the button is pressed.
    const set = createHash("sha256")
      .update([...trendIds].sort().join())
      .digest("hex")
      .slice(0, 12);
    const minute = Math.floor(now().getTime() / 60_000);
    const jobId = `${JOB_PREFIX}${post.id}-${set}-m${minute}`;
    await requestForecast({ postId: post.id, reason: "compare", trendIds }, jobId);
    return c.json({ status: "queued", jobId }, 202);
  });

  app.get("/comparisons/requests/:jobId", async (c) => {
    const jobId = c.req.param("jobId");
    const postId = z
      .uuid()
      .safeParse(jobId.slice(JOB_PREFIX.length, JOB_PREFIX.length + UUID_LENGTH));
    if (!jobId.startsWith(JOB_PREFIX) || !postId.success) {
      return c.json({ error: "not found" }, 404);
    }
    if (!(await ownPost(postId.data, c.var.user.id))) return c.json({ error: "not found" }, 404);
    return c.json(comparisonStatus(await jobState(jobId)));
  });

  return app;
}
