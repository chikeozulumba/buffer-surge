import { QUEUES, type TrendsKeywordPayload } from "@surge/shared";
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
  const deps: TrendsDeps = {
    getCached: (key) => redis.get(key),
    async enqueueKeyword(payload, jobId) {
      await queue.add("fetch", payload, {
        jobId,
        attempts: 2,
        removeOnComplete: { age: 3600 },
        removeOnFail: { age: 3600 },
      });
    },
  };
  return {
    deps,
    redis,
    queue,
    async close() {
      await queue.close();
      redis.disconnect();
    },
  };
}
