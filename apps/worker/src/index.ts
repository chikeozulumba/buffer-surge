import { BufferApiError, BufferReauthRequiredError } from "@surge/buffer-client";
import { createDb } from "@surge/db";
import {
  type BufferSyncPayload,
  bufferSyncPayload,
  type ForecastPayload,
  QUEUES,
} from "@surge/shared";
import { DelayedError, type Job, Queue, UnrecoverableError, Worker } from "bullmq";
import { syncBufferConnection } from "./buffer-sync.ts";
import { createTokenManager } from "./buffer-tokens.ts";
import { loadEnv } from "./env.ts";
import { createRedis } from "./redis.ts";
import { forecastEnqueuer, reconcileBufferSync } from "./schedule.ts";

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

const bufferSync = new Worker<BufferSyncPayload>(
  QUEUES.bufferSync,
  async (job: Job<BufferSyncPayload>, token?: string) => {
    const { connectionId } = bufferSyncPayload.parse(job.data);
    try {
      return await syncBufferConnection({ db, sql, tokens, enqueueForecasts }, connectionId);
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
bufferSync.on("failed", (job, err) =>
  console.error(`buffer-sync ${job?.data.connectionId ?? "?"} failed: ${err.message}`),
);

async function reconcile() {
  try {
    await reconcileBufferSync(db, syncQueue);
  } catch (err) {
    console.error("buffer-sync reconcile failed", err);
  }
}
await reconcile();
// Picks up new sign-ins within a minute.
const reconcileTimer = setInterval(reconcile, 60_000);

console.log(`worker started (redis ${connection.options.host}:${connection.options.port})`);

// M3 trends and M4 metric-snapshot consumers register here.
const closables: { close: () => Promise<void> }[] = [bufferSync, syncQueue, forecastQueue];

async function shutdown() {
  clearInterval(reconcileTimer);
  await Promise.all(closables.map((c) => c.close()));
  connection.disconnect();
  await sql.end();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
