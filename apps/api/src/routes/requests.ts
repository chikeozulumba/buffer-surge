import { type Db, schema } from "@surge/db";
import {
  createForecastRequest,
  type ForecastPayload,
  type ForecastRequestStatus,
} from "@surge/shared";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";

/** Queue a forecast the user asked for; the job id dedupes double clicks. */
export type RequestForecast = (payload: ForecastPayload, jobId: string) => Promise<void>;

/** A queued forecast job's state, as BullMQ reports it. */
export type ForecastJobState = (jobId: string) => Promise<{
  state: string;
  failedReason?: string | undefined;
  result?: unknown;
} | null>;

/** What the ML worker returns (see services/ml/surge_ml/pipeline.py). */
const jobResult = z
  .object({ status: z.string(), forecastId: z.string().optional(), reason: z.string().optional() })
  .partial();

const SKIP_MESSAGES: Record<string, string> = {
  missing: "This post is no longer in Buffer.",
};

export function requestStatus(job: Awaited<ReturnType<ForecastJobState>>): ForecastRequestStatus {
  if (!job) return { state: "unknown", forecastId: null, message: null };
  if (job.state === "completed") {
    const r = jobResult.safeParse(job.result);
    const result = r.success ? r.data : {};
    if (result.status === "forecast") {
      return { state: "done", forecastId: result.forecastId ?? null, message: null };
    }
    return {
      state: "skipped",
      forecastId: null,
      message: SKIP_MESSAGES[result.reason ?? ""] ?? "The forecast service skipped this request.",
    };
  }
  if (job.state === "failed") {
    // The worker's error text is internal; say what happened in user terms.
    return {
      state: "failed",
      forecastId: null,
      message: "The forecast service couldn't make it. Try again in a moment.",
    };
  }
  if (job.state === "active") return { state: "running", forecastId: null, message: null };
  return { state: "queued", forecastId: null, message: null };
}

/** Forecasts users ask for on a post: a timeline (1–30 days) and the sources to use. */
export function requestRoutes(
  db: Db,
  requestForecast: RequestForecast,
  jobState: ForecastJobState = async () => null,
  now = () => new Date(),
) {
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
    const jobId = `user-${post.id}-${horizonDays}d-${key}-m${minute}`;
    await requestForecast({ postId: post.id, reason: "user", horizonDays, sources }, jobId);
    return c.json({ status: "queued", jobId }, 202);
  });

  // How a requested forecast is getting on (the page polls this after asking).
  app.get("/posts/:id/forecasts/requests/:jobId", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    const jobId = c.req.param("jobId");
    if (!id.success || !jobId.startsWith(`user-${id.data}-`)) {
      return c.json({ error: "not found" }, 404);
    }
    const [post] = await db
      .select({ id: schema.posts.id })
      .from(schema.posts)
      .where(and(eq(schema.posts.id, id.data), eq(schema.posts.userId, c.var.user.id)));
    if (!post) return c.json({ error: "not found" }, 404);
    const body: ForecastRequestStatus = requestStatus(await jobState(jobId));
    return c.json(body);
  });

  return app;
}
