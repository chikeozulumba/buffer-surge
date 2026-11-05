import { BufferApiError, BufferReauthRequiredError } from "@surge/buffer-client";
import { createDb } from "@surge/db";
import {
  type BufferSyncPayload,
  bufferSyncPayload,
  type ForecastPayload,
  type MetricSnapshotPayload,
  metricSnapshotPayload,
  QUEUES,
  type TrainPayload,
  type TrendsKeywordPayload,
  type TrendsRssPayload,
  trendsKeywordPayload,
  trendsRssPayload,
} from "@surge/shared";
import { createTrendVendor } from "@surge/sources";
import { DelayedError, type Job, Queue, UnrecoverableError, Worker } from "bullmq";
import { syncBufferConnection } from "./buffer-sync.ts";
import { createTokenManager } from "./buffer-tokens.ts";
import { loadEnv } from "./env.ts";
import { takeMetricSnapshot } from "./metric-snapshot.ts";
import { createRedis } from "./redis.ts";
import {
  forecastEnqueuer,
  metricSnapshotEnqueuer,
  recheckEnqueuer,
  reconcileBufferSync,
  reconcileTraining,
  reconcileTrends,
} from "./schedule.ts";
import { syncDecision } from "./sync-cadence.ts";
import { keywordInterestJob, pollTrendingNow } from "./trends.ts";

const env = loadEnv();
const connection = createRedis(env.REDIS_URL);
const { db, sql } = createDb(env.DATABASE_URL);

const tokens = createTokenManager({
  db,
  secret: env.BETTER_AUTH_SECRET,
  clientId: env.BUFFER_CLIENT_ID,
  clientSecret: env.BUFFER_CLIENT_SECRET,
});

const syncQueue = new Queue<BufferSyncPayload>(QUEUES.bufferSync, { connection });
const forecastQueue = new Queue<ForecastPayload>(QUEUES.forecast, { connection });
const enqueueForecasts = forecastEnqueuer(forecastQueue);
const enqueueRechecks = recheckEnqueuer(forecastQueue);
const metricQueue = new Queue<MetricSnapshotPayload>(QUEUES.metricSnapshot, { connection });
const enqueueMetricSnapshots = metricSnapshotEnqueuer(metricQueue);

const bufferSync = new Worker<BufferSyncPayload>(
  QUEUES.bufferSync,
  async (job: Job<BufferSyncPayload>, token?: string) => {
    const { connectionId, manual } = bufferSyncPayload.parse(job.data);
    // Scheduled ticks come every 15 min; idle connections sync hourly (sync-cadence.ts).
    // "Sync now" skips the cadence (the API caps it to one per 2 minutes).
    if (!manual) {
      const decision = await syncDecision(db, connectionId, new Date());
      if (!decision.due) return { status: "skipped", reason: decision.reason };
    }
    try {
      return await syncBufferConnection(
        { db, sql, tokens, enqueueForecasts, enqueueMetricSnapshots, enqueueRechecks },
        connectionId,
      );
    } catch (err) {
      // Revoked grant: retrying can't help until the user signs in again.
      if (err instanceof BufferReauthRequiredError) throw new UnrecoverableError(err.message);
      // Rate limited: wait out Buffer's Retry-After without spending an attempt.
      if (err instanceof BufferApiError && err.isRateLimited && token) {
        await job.moveToDelayed(Date.now() + (err.retryAfter ?? 900) * 1000, token);
        throw new DelayedError();
      }
      throw err;
    }
  },
  { connection, concurrency: 4 },
);
// One line per sync, so production shows what happened (counts only, no content).
bufferSync.on("completed", (job, result) =>
  console.log(`buffer-sync ${job.data.connectionId}: ${JSON.stringify(result)}`),
);
bufferSync.on("failed", (job, err) =>
  console.error(`buffer-sync ${job?.data.connectionId ?? "?"} failed: ${err.message}`),
);

// ── Metric snapshots (M4) ────────────────────────────────────────────
const metricSnapshot = new Worker<MetricSnapshotPayload>(
  QUEUES.metricSnapshot,
  async (job) => takeMetricSnapshot({ db }, metricSnapshotPayload.parse(job.data)),
  { connection, concurrency: 8 },
);
metricSnapshot.on("failed", (job, err) =>
  console.error(
    `metric-snapshot ${job?.data.postId ?? "?"} d${job?.data.day ?? "?"} failed: ${err.message}`,
  ),
);

// ── Trends (M3) ──────────────────────────────────────────────────────
const vendor = createTrendVendor({ apiKey: env.TRENDS_VENDOR_API_KEY });
const trendsRssQueue = new Queue<TrendsRssPayload>(QUEUES.trendsRss, { connection });
const trainQueue = new Queue<TrainPayload>(QUEUES.train, { connection });

const trendsRss = new Worker<TrendsRssPayload>(
  QUEUES.trendsRss,
  async (job) => pollTrendingNow({ db }, trendsRssPayload.parse(job.data).country),
  // One feed at a time: 10 light requests an hour, never a burst at Google.
  { connection, concurrency: 1 },
);
trendsRss.on("completed", (job) => console.log(`trends-rss ${job.data.country}: ok`));
trendsRss.on("failed", (job, err) =>
  console.error(`trends-rss ${job?.data.country ?? "?"} failed: ${err.message}`),
);

const trendsKeyword = new Worker<TrendsKeywordPayload>(
  QUEUES.trendsKeyword,
  async (job) => {
    const { term, country } = trendsKeywordPayload.parse(job.data);
    const { cached } = await keywordInterestJob({ db, redis: connection, vendor }, term, country);
    return { cached };
  },
  { connection, concurrency: 4 },
);
trendsKeyword.on("failed", (job, err) =>
  console.error(`trends-keyword ${job?.data.term ?? "?"} failed: ${err.message}`),
);

async function reconcile() {
  try {
    await reconcileBufferSync(db, syncQueue);
  } catch (err) {
    console.error("buffer-sync reconcile failed", err);
  }
  try {
    await reconcileTrends(db, trendsRssQueue);
  } catch (err) {
    console.error("trends reconcile failed", err);
  }
  try {
    await reconcileTraining(trainQueue);
  } catch (err) {
    console.error("training schedule failed", err);
  }
  await logQueueCounts();
}

// Queue depths, logged when they change: shows stuck or idle queues in production.
let lastCounts = "";
async function logQueueCounts() {
  try {
    const queues = [syncQueue, forecastQueue, metricQueue, trendsRssQueue, trainQueue];
    const parts = await Promise.all(
      queues.map(async (q) => {
        const c = await q.getJobCounts("wait", "active", "delayed", "completed", "failed");
        return `${q.name} w${c.wait} a${c.active} d${c.delayed} c${c.completed} f${c.failed}`;
      }),
    );
    const line = parts.join(" | ");
    if (line !== lastCounts) console.log(`queues: ${line}`);
    lastCounts = line;
  } catch (err) {
    console.error("queue counts failed", err);
  }
}
await reconcile();
// Picks up new sign-ins within a minute.
const reconcileTimer = setInterval(reconcile, 60_000);

console.log(`worker started (redis ${connection.options.host}:${connection.options.port})`);

const closables: { close: () => Promise<void> }[] = [
  bufferSync,
  metricSnapshot,
  trendsRss,
  trendsKeyword,
  syncQueue,
  forecastQueue,
  metricQueue,
  trendsRssQueue,
  trainQueue,
];

async function shutdown() {
  clearInterval(reconcileTimer);
  await Promise.all(closables.map((c) => c.close()));
  connection.disconnect();
  await sql.end();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
