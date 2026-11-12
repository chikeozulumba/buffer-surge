import {
  type AlertCheckPayload,
  type AudienceSyncPayload,
  type BufferSyncPayload,
  type ForecastPayload,
  QUEUES,
  type TrendsKeywordPayload,
} from "@surge/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { TrendsDeps } from "./routes/trends.ts";

/** Redis-backed trends deps: the keyword cache and the trends-keyword queue. */
export function createTrendsDeps(redisUrl: string, opts: { prefix?: string } = {}) {
  // BullMQ needs unlimited retries per request on its connection.
  // family 0: IPv4 or IPv6 (Railway's private network can be IPv6-only).
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: null, family: 0 });
  const queue = new Queue<TrendsKeywordPayload>(QUEUES.trendsKeyword, {
    connection: redis,
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  });
  const forecasts = new Queue<ForecastPayload>(QUEUES.forecast, {
    connection: redis,
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  });
  const syncs = new Queue<BufferSyncPayload>(QUEUES.bufferSync, {
    connection: redis,
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  });
  const audience = new Queue<AudienceSyncPayload>(QUEUES.audienceSync, {
    connection: redis,
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  });
  const alertChecks = new Queue<AlertCheckPayload>(QUEUES.alertCheck, {
    connection: redis,
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  });
  /** Check an alert now (after it's created, edited or resumed). */
  async function requestAlertCheck(alertId: string) {
    await alertChecks.add(
      "check",
      { alertId },
      {
        jobId: `alert-now-${alertId}-${Date.now()}`,
        attempts: 2,
        backoff: { type: "fixed", delay: 30_000 },
        removeOnComplete: { age: 24 * 3600 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    );
  }
  /** Read a newly connected account's audience straight away. */
  async function requestAudienceSync(connectionId: string) {
    await audience.add(
      "sync",
      { connectionId },
      {
        jobId: `audience-${connectionId}-connect-${Date.now()}`,
        attempts: 3,
        backoff: { type: "exponential", delay: 60_000 },
        removeOnComplete: { age: 24 * 3600 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    );
  }
  /** "Sync now": a manual buffer-sync job (same retry options as scheduled ones). */
  async function requestSync(connectionId: string, jobId: string) {
    await syncs.add(
      "sync",
      { connectionId, manual: true },
      {
        jobId,
        attempts: 3,
        backoff: { type: "exponential", delay: 60_000 },
        removeOnComplete: { age: 24 * 3600, count: 1000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    );
  }
  /** "Sync now" daily cap: the day's manual-sync windows, one Redis set per connection and day. */
  async function claimManualSync(connectionId: string, day: number, window: number, cap: number) {
    const key = `buffer:manual-sync:${connectionId}:${day}`;
    if (await redis.sismember(key, String(window))) return true;
    if ((await redis.scard(key)) >= cap) return false;
    await redis
      .multi()
      .sadd(key, String(window))
      .expire(key, 2 * 24 * 3600)
      .exec();
    return true;
  }
  /** A forecast the user asked for (timeline and sources in the payload). */
  async function requestForecast(payload: ForecastPayload, jobId: string) {
    await forecasts.add("forecast", payload, {
      jobId,
      attempts: 2,
      backoff: { type: "fixed", delay: 30_000 },
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 7 * 24 * 3600 },
    });
  }
  /** A requested forecast's state (for the page's progress). */
  async function forecastJobState(jobId: string) {
    const job = await forecasts.getJob(jobId);
    if (!job) return null;
    return { state: await job.getState(), failedReason: job.failedReason, result: job.returnvalue };
  }
  /** Re-forecast posts (e.g. after the user changes target countries). */
  async function refreshForecasts(postIds: string[]) {
    const at = Date.now();
    await forecasts.addBulk(
      postIds.map((postId) => ({
        name: "forecast",
        data: { postId, reason: "changed" as const },
        opts: {
          jobId: `refresh-${postId}-${at}`,
          attempts: 3,
          backoff: { type: "exponential", delay: 30_000 },
          removeOnComplete: { age: 24 * 3600 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      })),
    );
  }
  const deps: TrendsDeps = {
    getCached: (key) => redis.get(key),
    async enqueueKeyword(payload, jobId) {
      await queue.add("fetch", payload, {
        jobId,
        // No retry: each attempt is a paid vendor request.
        attempts: 1,
        removeOnComplete: { age: 3600 },
        removeOnFail: { age: 3600 },
      });
    },
  };
  return {
    deps,
    redis,
    queue,
    refreshForecasts,
    requestSync,
    claimManualSync,
    requestForecast,
    forecastJobState,
    requestAudienceSync,
    requestAlertCheck,
    async close() {
      await Promise.all([
        queue.close(),
        forecasts.close(),
        syncs.close(),
        audience.close(),
        alertChecks.close(),
      ]);
      redis.disconnect();
    },
  };
}
