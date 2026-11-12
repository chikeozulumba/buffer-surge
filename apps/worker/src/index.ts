import { captureError, initSentry } from "./sentry.ts";

initSentry("worker");

import { readdir } from "node:fs/promises";
import { BufferApiError, BufferReauthRequiredError } from "@surge/buffer-client";
import { createDb } from "@surge/db";
import {
  type AlertActionPayload,
  type AlertCheckPayload,
  type AudienceSyncPayload,
  alertActionPayload,
  audienceSyncPayload,
  type BufferSyncPayload,
  bufferSyncPayload,
  type CountryContextPayload,
  countryContextPayload,
  type ForecastPayload,
  type MetricSnapshotPayload,
  metricSnapshotPayload,
  QUEUES,
  type SocialTrendsPayload,
  socialTrendsPayload,
  type TrainPayload,
  type TrendsKeywordPayload,
  type TrendsRssPayload,
  trendsKeywordPayload,
  trendsRssPayload,
} from "@surge/shared";
import { createTrendVendor } from "@surge/sources";
import { DelayedError, type Job, Queue, UnrecoverableError, Worker } from "bullmq";
import { runAlertAction } from "./alert-actions.ts";
import { syncAudience } from "./audience-sync.ts";
import { rebuildBenchmarks } from "./benchmarks.ts";
import { createBudget, rateLimitDelayMs } from "./buffer-budget.ts";
import { bufferKeyStore } from "./buffer-keys.ts";
import { syncBufferConnection } from "./buffer-sync.ts";
import { createTokenManager } from "./buffer-tokens.ts";
import { refreshHolidays, refreshNews } from "./country-context.ts";
import { backupDatabase, backupName } from "./db-backup.ts";
import { resendSender } from "./email.ts";
import { loadEnv } from "./env.ts";
import { takeMetricSnapshot } from "./metric-snapshot.ts";
import { newsProvidersFromEnv } from "./news-providers.ts";
import { createRedis } from "./redis.ts";
import {
  forecastEnqueuer,
  metricSnapshotEnqueuer,
  recheckEnqueuer,
  reconcileAlerts,
  reconcileAudience,
  reconcileBackups,
  reconcileBenchmarks,
  reconcileBufferSync,
  reconcileCountryContext,
  reconcileForecastRules,
  reconcileSocialTrends,
  reconcileTraining,
  reconcileTrends,
  reconcileXTrends,
} from "./schedule.ts";
import { pollSocialTrends } from "./social-trends.ts";
import { syncDecision } from "./sync-cadence.ts";
import { keywordInterestJob, pollTrendingNow } from "./trends.ts";
import { pollXTrends } from "./x-trends.ts";

const env = loadEnv();

/** " (UND_ERR_CONNECT_TIMEOUT)" for a network error, so "fetch failed" says why. */
function causeOf(err: Error): string {
  const cause = err.cause as { code?: unknown; message?: unknown } | undefined;
  const why = cause?.code ?? cause?.message;
  return typeof why === "string" ? ` (${why})` : "";
}

/** Report a job's failure to Sentry once its retries are used up (not every attempt). */
function reportFinal(queue: string, job: Job | undefined, err: Error) {
  if (err instanceof DelayedError) return;
  if (job && job.attemptsMade < (job.opts.attempts ?? 1)) return;
  captureError(err, { queue, jobId: job?.id, attempts: job?.attemptsMade });
}
const connection = createRedis(env.REDIS_URL);
const { db, sql } = createDb(env.DATABASE_URL);

const bufferKeys = bufferKeyStore(db, env.BETTER_AUTH_SECRET);
const tokens = createTokenManager({
  db,
  secret: env.BETTER_AUTH_SECRET,
  clientId: env.BUFFER_CLIENT_ID,
  clientSecret: env.BUFFER_CLIENT_SECRET,
});

const budget = createBudget(connection);

const syncQueue = new Queue<BufferSyncPayload>(QUEUES.bufferSync, { connection });
const forecastQueue = new Queue<ForecastPayload>(QUEUES.forecast, { connection });
const enqueueForecasts = forecastEnqueuer(forecastQueue);
const enqueueRechecks = recheckEnqueuer(forecastQueue);
const metricQueue = new Queue<MetricSnapshotPayload>(QUEUES.metricSnapshot, { connection });
const enqueueMetricSnapshots = metricSnapshotEnqueuer(metricQueue);

const bufferSync = new Worker<BufferSyncPayload>(
  QUEUES.bufferSync,
  async (job: Job<BufferSyncPayload>, token?: string) => {
    const { connectionId, manual, rateLimitDeferrals = 0 } = bufferSyncPayload.parse(job.data);
    // Scheduled ticks come every 15 min; idle connections sync hourly, and
    // both slow down when Buffer's shared budget runs short (sync-cadence.ts).
    // "Sync now" skips the cadence (the API caps it) but not a nearly-spent budget.
    const decision = await syncDecision(db, connectionId, new Date(), {
      budget: await budget.level(),
      manual: !!manual,
    });
    if (!decision.due) return { status: "skipped", reason: decision.reason };
    try {
      return await syncBufferConnection(
        {
          db,
          sql,
          tokens,
          enqueueForecasts,
          enqueueMetricSnapshots,
          enqueueRechecks,
          onRateLimit: budget.record,
          metricsKey: bufferKeys.get,
          onMetricsKeyRejected: bufferKeys.reject,
        },
        connectionId,
      );
    } catch (err) {
      // Revoked grant: retrying can't help until the user signs in again.
      if (err instanceof BufferReauthRequiredError) throw new UnrecoverableError(err.message);
      // Rate limited: wait out Buffer's Retry-After (plus jitter) without
      // spending an attempt, a few times at most; then report it and stop.
      // The next scheduled tick tries again once the budget allows.
      if (err instanceof BufferApiError && err.isRateLimited && token) {
        const delay = rateLimitDelayMs(err.retryAfter, rateLimitDeferrals);
        if (delay === null) {
          captureError(err, { queue: QUEUES.bufferSync, jobId: job.id, rateLimitDeferrals });
          throw new UnrecoverableError(
            `Buffer rate limit: gave up after ${rateLimitDeferrals} waits (Retry-After ${err.retryAfter ?? "?"} s)`,
          );
        }
        await job.updateData({ ...job.data, rateLimitDeferrals: rateLimitDeferrals + 1 });
        await job.moveToDelayed(Date.now() + delay, token);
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
bufferSync.on("failed", (job, err) => {
  console.error(`buffer-sync ${job?.data.connectionId ?? "?"} failed: ${err.message}`);
  // A revoked grant is the user's to fix (they're asked to reconnect), not a bug.
  if (!(err instanceof UnrecoverableError)) reportFinal(QUEUES.bufferSync, job, err);
});

// ── Metric snapshots (M4) ────────────────────────────────────────────
const metricSnapshot = new Worker<MetricSnapshotPayload>(
  QUEUES.metricSnapshot,
  async (job) => takeMetricSnapshot({ db }, metricSnapshotPayload.parse(job.data)),
  { connection, concurrency: 8 },
);
metricSnapshot.on("failed", (job, err) => {
  console.error(
    `metric-snapshot ${job?.data.postId ?? "?"} d${job?.data.day ?? "?"} failed: ${err.message}`,
  );
  reportFinal(QUEUES.metricSnapshot, job, err);
});

// ── Trends (M3) ──────────────────────────────────────────────────────
const vendor = createTrendVendor({
  dataForSeo: { login: env.DATAFORSEO_LOGIN, password: env.DATAFORSEO_PASSWORD },
});
console.log(`keyword interest: ${vendor.name}`);
const trendsRssQueue = new Queue<TrendsRssPayload>(QUEUES.trendsRss, { connection });
const trainQueue = new Queue<TrainPayload>(QUEUES.train, { connection });

const trendsRss = new Worker<TrendsRssPayload>(
  QUEUES.trendsRss,
  async (job) => pollTrendingNow({ db }, trendsRssPayload.parse(job.data).country),
  // One feed at a time: 10 light requests an hour, never a burst at Google.
  { connection, concurrency: 1 },
);
trendsRss.on("completed", (job) => console.log(`trends-rss ${job.data.country}: ok`));
trendsRss.on("failed", (job, err) => {
  console.error(`trends-rss ${job?.data.country ?? "?"} failed: ${err.message}`);
  reportFinal(QUEUES.trendsRss, job, err);
});

const trendsKeyword = new Worker<TrendsKeywordPayload>(
  QUEUES.trendsKeyword,
  async (job) => {
    const { term, country } = trendsKeywordPayload.parse(job.data);
    // The fake vendor is free; a paid one is capped per day.
    const dailyLimit = vendor.name === "fake" ? undefined : env.DATAFORSEO_DAILY_LIMIT;
    const { cached, limited } = await keywordInterestJob(
      { db, redis: connection, vendor, ...(dailyLimit === undefined ? {} : { dailyLimit }) },
      term,
      country,
    );
    if (limited) console.warn(`trends-keyword: daily limit of ${dailyLimit} reached`);
    return { cached, limited: limited ?? false };
  },
  // One paid read at a time.
  { connection, concurrency: 1 },
);
trendsKeyword.on("failed", (job, err) => {
  console.error(`trends-keyword ${job?.data.term ?? "?"} failed: ${err.message}`);
  reportFinal(QUEUES.trendsKeyword, job, err);
});

// X trends: only with X_BEARER_TOKEN (paid API). Polled every 3 hours per
// targeted country X supports; one request at a time.
const xTrendsQueue = new Queue<TrendsRssPayload>(QUEUES.xTrends, { connection });
const xToken = env.X_BEARER_TOKEN;
const xTrends = xToken
  ? new Worker<TrendsRssPayload>(
      QUEUES.xTrends,
      async (job) =>
        pollXTrends({ db, bearerToken: xToken }, trendsRssPayload.parse(job.data).country),
      { connection, concurrency: 1 },
    )
  : null;
xTrends?.on("completed", (job, r) => console.log(`x-trends ${job.data.country}: ${r.items}`));
xTrends?.on("failed", (job, err) => {
  console.error(`x-trends ${job?.data.country ?? "?"} failed: ${err.message}`);
  reportFinal(QUEUES.xTrends, job, err);
});

// Free trend sources (Wikipedia most-read, Mastodon hashtags, and YouTube
// trending with YOUTUBE_API_KEY) per country, beside Google's and X's.
const socialTrendsQueue = new Queue<SocialTrendsPayload>(QUEUES.socialTrends, { connection });
const socialTrends = new Worker<SocialTrendsPayload>(
  QUEUES.socialTrends,
  async (job) => {
    const { source, country } = socialTrendsPayload.parse(job.data);
    return pollSocialTrends({ db, youtubeApiKey: env.YOUTUBE_API_KEY }, source, country);
  },
  { connection, concurrency: 2 },
);
socialTrends.on("completed", (job, r) =>
  console.log(`social-trends ${job.data.source} ${job.data.country}: ${r.items}`),
);
socialTrends.on("failed", (job, err) => {
  console.error(
    `social-trends ${job?.data.source ?? "?"} ${job?.data.country ?? "?"} failed: ${err.message}${causeOf(err)}`,
  );
  reportFinal(QUEUES.socialTrends, job, err);
});

// Country context: public holidays (Nager.Date) and news (GDELT, Google
// News, and any keyed news API). GDELT allows one request every 5 seconds,
// so one job per 10 s.
const newsProviders = newsProvidersFromEnv(env);
console.log(`news sources: ${newsProviders.map((p) => p.id).join(", ")}`);
const contextQueue = new Queue<CountryContextPayload>(QUEUES.countryContext, { connection });
const countryContext = new Worker<CountryContextPayload>(
  QUEUES.countryContext,
  async (job) => {
    const p = countryContextPayload.parse(job.data);
    return p.kind === "holidays"
      ? refreshHolidays({ db }, p.country)
      : refreshNews({ db, providers: newsProviders }, p.country, p.category);
  },
  { connection, concurrency: 1, limiter: { max: 1, duration: 10_000 } },
);
countryContext.on("completed", (job, r) =>
  console.log(`country-context ${job.name} ${job.data.country}: ${JSON.stringify(r)}`),
);
countryContext.on("failed", (job, err) => {
  console.error(
    `country-context ${job?.name ?? "?"} ${job?.data.country ?? "?"} failed: ${err.message}${causeOf(err)}`,
  );
  reportFinal(QUEUES.countryContext, job, err);
});

// Audience insights: each connected Instagram or YouTube account, daily.
const audienceApps = {
  ...(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET && env.INSTAGRAM_CONFIG_ID
    ? { instagram: { clientId: env.INSTAGRAM_APP_ID, clientSecret: env.INSTAGRAM_APP_SECRET } }
    : {}),
  ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { youtube: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
    : {}),
};
const audienceQueue = new Queue<AudienceSyncPayload>(QUEUES.audienceSync, { connection });
const alertCheckQueue = new Queue<AlertCheckPayload>(QUEUES.alertCheck, { connection });
const audienceSync = new Worker<AudienceSyncPayload>(
  QUEUES.audienceSync,
  async (job) =>
    syncAudience(
      { db, secret: env.BETTER_AUTH_SECRET, apps: audienceApps },
      audienceSyncPayload.parse(job.data).connectionId,
    ),
  { connection, concurrency: 2 },
);
audienceSync.on("completed", (job, r) =>
  console.log(`audience-sync ${job.data.connectionId}: ${JSON.stringify(r)}`),
);
audienceSync.on("failed", (job, err) => {
  console.error(`audience-sync ${job?.data.connectionId ?? "?"} failed: ${err.message}`);
  reportFinal(QUEUES.audienceSync, job, err);
});

// Anonymised benchmarks: rebuilt nightly from opted-in users' sent posts.
const benchmarksQueue = new Queue<Record<string, never>>(QUEUES.benchmarks, { connection });
const benchmarksWorker = new Worker(QUEUES.benchmarks, async () => rebuildBenchmarks({ db }), {
  connection,
  concurrency: 1,
});
benchmarksWorker.on("completed", (_job, r) => console.log(`benchmarks: ${JSON.stringify(r)}`));
benchmarksWorker.on("failed", (job, err) => {
  console.error(`benchmarks failed: ${err.message}`);
  reportFinal(QUEUES.benchmarks, job, err);
});

// ── Alert actions ────────────────────────────────────────────────────
// What a fired trigger does: in-app notes, emails (Resend), a suggested time,
// caption ideas tied to the trend, hold warnings. Queued by the ML worker.
const alertActionQueue = new Queue<AlertActionPayload>(QUEUES.alertAction, { connection });
const sendEmail = env.EMAIL_API_KEY ? resendSender(env.EMAIL_API_KEY, env.EMAIL_FROM) : null;
const alertActions = new Worker<AlertActionPayload>(
  QUEUES.alertAction,
  async (job) => {
    const payload = alertActionPayload.parse(job.data);
    const result = await runAlertAction(
      {
        db,
        sendEmail,
        appUrl: env.APP_URL,
        requestCaptions: async (postId, jobId) => {
          await forecastQueue.add(
            "forecast",
            { postId, reason: "captions" },
            { jobId, attempts: 2, removeOnComplete: { age: 24 * 3600 } },
          );
        },
      },
      payload,
    );
    if (result.status === "deferred") {
      // Quiet hours: try again when they end.
      await alertActionQueue.add("act", payload, {
        jobId: `${job.id}-later`,
        delay: Math.max(0, result.until.getTime() - Date.now()),
        attempts: 3,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: { age: 7 * 24 * 3600 },
      });
    }
    return result;
  },
  { connection, concurrency: 4 },
);
alertActions.on("completed", (job, r) =>
  console.log(`alert-action ${job.data.action}: ${JSON.stringify(r)}`),
);
alertActions.on("failed", (job, err) => {
  console.error(`alert-action ${job?.data.action ?? "?"} failed: ${err.message}`);
  reportFinal(QUEUES.alertAction, job, err);
});

// ── Database backups ─────────────────────────────────────────────────
// Nightly pg_dump to the backup volume (BACKUP_DIR); off when it isn't set.
const backupQueue = new Queue<Record<string, never>>(QUEUES.dbBackup, { connection });
const dbBackup = new Worker(
  QUEUES.dbBackup,
  async () => backupDatabase({ databaseUrl: env.DATABASE_URL, dir: env.BACKUP_DIR }),
  { connection, concurrency: 1 },
);
dbBackup.on("completed", (_job, result) => console.log(`db-backup: ${JSON.stringify(result)}`));
dbBackup.on("failed", (job, err) => {
  console.error(`db-backup failed: ${err.message}`);
  reportFinal(QUEUES.dbBackup, job, err);
});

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
    if (xToken) await reconcileXTrends(db, xTrendsQueue);
    else {
      // Token removed: stop scheduling polls nothing would run.
      for (const sch of await xTrendsQueue.getJobSchedulers()) {
        await xTrendsQueue.removeJobScheduler(sch.key);
      }
    }
  } catch (err) {
    console.error("x-trends reconcile failed", err);
  }
  try {
    await reconcileSocialTrends(db, socialTrendsQueue, { youtubeApiKey: env.YOUTUBE_API_KEY });
  } catch (err) {
    console.error("social-trends reconcile failed", err);
  }
  try {
    await reconcileBenchmarks(benchmarksQueue);
  } catch (err) {
    console.error("benchmarks schedule failed", err);
  }
  try {
    await reconcileAudience(db, audienceQueue);
  } catch (err) {
    console.error("audience reconcile failed", err);
  }
  try {
    await reconcileCountryContext(db, contextQueue);
  } catch (err) {
    console.error("country-context reconcile failed", err);
  }
  try {
    const { ended } = await reconcileAlerts(db, alertCheckQueue);
    if (ended) console.log(`alerts: ended ${ended}`);
  } catch (err) {
    console.error("alerts reconcile failed", err);
  }
  try {
    const queued = await reconcileForecastRules(db, forecastQueue);
    if (queued) console.log(`forecast rules: re-forecasting ${queued} unsent post(s)`);
  } catch (err) {
    console.error("forecast rules reconcile failed", err);
  }
  try {
    await reconcileTraining(trainQueue);
  } catch (err) {
    console.error("training schedule failed", err);
  }
  if (env.BACKUP_DIR) {
    try {
      await reconcileBackups(backupQueue);
    } catch (err) {
      console.error("backup schedule failed", err);
    }
  }
  await logQueueCounts();
}

// Queue depths, logged when they change: shows stuck or idle queues in production.
let lastCounts = "";
async function logQueueCounts() {
  try {
    const queues = [
      syncQueue,
      forecastQueue,
      metricQueue,
      trendsRssQueue,
      xTrendsQueue,
      socialTrendsQueue,
      contextQueue,
      audienceQueue,
      benchmarksQueue,
      trainQueue,
      backupQueue,
    ];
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
// No backup yet today (first deploy, or the worker was down at 03:00): take one now.
if (env.BACKUP_DIR) {
  const today = backupName(new Date());
  const have = await readdir(env.BACKUP_DIR).catch(() => [] as string[]);
  if (!have.includes(today)) {
    await backupQueue.add("backup", {}, { jobId: `startup-${today}`, removeOnComplete: true });
  }
}
// Picks up new sign-ins within a minute.
const reconcileTimer = setInterval(reconcile, 60_000);

console.log(`worker started (redis ${connection.options.host}:${connection.options.port})`);

const closables: { close: () => Promise<void> }[] = [
  bufferSync,
  metricSnapshot,
  trendsRss,
  trendsKeyword,
  dbBackup,
  backupQueue,
  syncQueue,
  forecastQueue,
  metricQueue,
  trendsRssQueue,
  xTrendsQueue,
  socialTrendsQueue,
  socialTrends,
  contextQueue,
  countryContext,
  audienceQueue,
  audienceSync,
  alertCheckQueue,
  alertActionQueue,
  alertActions,
  benchmarksQueue,
  benchmarksWorker,
  ...(xTrends ? [xTrends] : []),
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
