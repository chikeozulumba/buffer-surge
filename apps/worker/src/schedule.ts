import { type Db, schema } from "@surge/db";
import {
  type AlertCheckPayload,
  AUDIENCE_SYNC_EVERY_MS,
  type AudienceSyncPayload,
  BENCHMARKS_CRON,
  type BufferSyncPayload,
  type CountryContextPayload,
  FORECAST_RULES_SINCE,
  type ForecastPayload,
  HOLIDAYS_REFRESH_EVERY_MS,
  type MetricSnapshotPayload,
  NEWS_REFRESH_EVERY_MS,
  POST_STATUS_GROUPS,
  SOCIAL_TREND_SOURCES,
  type SocialTrendSource,
  type SocialTrendsPayload,
  socialTrendSource,
  TREND_COUNTRIES,
  TRENDS_POLL_EVERY_MS,
  type TrainPayload,
  type TrendsRssPayload,
  X_SOURCE,
  X_TRENDS_POLL_EVERY_MS,
  X_WOEIDS,
} from "@surge/shared";
import type { Queue } from "bullmq";
import { and, eq, exists, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { ForecastJob, RecheckJob } from "./buffer-sync.ts";
import type { MetricSnapshotJob } from "./metric-snapshot.ts";
import { socialSourceCovers } from "./social-trends.ts";

export const BUFFER_SYNC_EVERY_MS = 15 * 60 * 1000;

const schedulerId = (accountId: string) => `buffer-sync-${accountId}`;

export const syncJobOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 60_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

/**
 * Keep one 15-minute `buffer-sync` scheduler per Buffer connection, and run
 * a first sync straight away for connections that have never synced (a
 * user who just signed in shouldn't wait 15 minutes). Idempotent, so every
 * worker process can run it.
 */
export async function reconcileBufferSync(db: Db, queue: Queue<BufferSyncPayload>) {
  const connections = await db
    .select({ id: schema.account.id, lastSucceededAt: schema.bufferSyncState.lastSucceededAt })
    .from(schema.account)
    .leftJoin(schema.bufferSyncState, eq(schema.bufferSyncState.accountId, schema.account.id))
    .where(eq(schema.account.providerId, "buffer"));

  const wanted = new Set(connections.map((c) => schedulerId(c.id)));
  for (const s of await queue.getJobSchedulers()) {
    if (s.key.startsWith("buffer-sync-") && !wanted.has(s.key))
      await queue.removeJobScheduler(s.key);
  }

  let started = 0;
  for (const c of connections) {
    await queue.upsertJobScheduler(
      schedulerId(c.id),
      { every: BUFFER_SYNC_EVERY_MS },
      { name: "sync", data: { connectionId: c.id }, opts: syncJobOptions },
    );
    if (!c.lastSucceededAt) {
      // Fixed id: while this job exists (including failed, for removeOnFail.age), it isn't added twice.
      await queue.add(
        "sync",
        { connectionId: c.id },
        { ...syncJobOptions, jobId: `first-${c.id}` },
      );
      started++;
    }
  }
  return { connections: connections.length, firstSyncs: started };
}

/** Queue forecasts; a job id per content hash means a re-read of the same post adds nothing. */
export function forecastEnqueuer(queue: Queue<ForecastPayload>) {
  return async (jobs: ForecastJob[]) => {
    await queue.addBulk(
      jobs.map(({ contentHash, ...data }) => ({
        name: "forecast",
        data,
        opts: {
          jobId: `forecast-${data.postId}-${contentHash.slice(0, 16)}`,
          attempts: 3,
          backoff: { type: "exponential", delay: 30_000 },
          removeOnComplete: { age: 24 * 3600 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      })),
    );
  };
}

/**
 * Pre-publish re-checks: a forecast job delayed to the user's lead before the
 * due time. The id includes the due time and lead, so re-adding is a no-op
 * and a reschedule or new lead adds a separate job (the old one is skipped
 * as stale).
 */
export function recheckEnqueuer(queue: Queue<ForecastPayload>, now: () => Date = () => new Date()) {
  return async (jobs: RecheckJob[]) => {
    await queue.addBulk(
      jobs.map(({ postId, dueAt, leadMinutes }) => ({
        name: "forecast",
        data: {
          postId,
          reason: "pre-publish-recheck" as const,
          dueAt: dueAt.toISOString(),
          leadMinutes,
        },
        opts: {
          jobId: `recheck-${postId}-${dueAt.getTime()}-l${leadMinutes}`,
          delay: Math.max(0, dueAt.getTime() - leadMinutes * 60_000 - now().getTime()),
          attempts: 2,
          backoff: { type: "fixed", delay: 60_000 },
          removeOnComplete: { age: 7 * 24 * 3600 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      })),
    );
  };
}

/**
 * One hourly `trends-rss` scheduler per country, and an immediate poll for
 * countries whose last good poll is over an hour old (a fresh deploy
 * shouldn't wait an hour). The immediate job's id includes the hour, so
 * several worker processes starting together poll each country once.
 */
export async function reconcileTrends(
  db: Db,
  queue: Queue<TrendsRssPayload>,
  now: () => Date = () => new Date(),
) {
  // Only the countries users have chosen as target countries; schedulers for
  // countries nobody targets any more are removed.
  const targeted = await db
    .select({ code: sql<string>`distinct unnest(${schema.userPreferences.targetCountries})` })
    .from(schema.userPreferences);
  const codes = new Set<string>(targeted.map((t) => t.code));
  for (const s of await queue.getJobSchedulers()) {
    const code = s.key.replace(/^trends-rss-/, "");
    if (s.key.startsWith("trends-rss-") && !codes.has(code)) await queue.removeJobScheduler(s.key);
  }

  const polls = new Map(
    (await db.select().from(schema.trendPollState)).map((p) => [p.country, p.lastSucceededAt]),
  );
  const hour = Math.floor(now().getTime() / TRENDS_POLL_EVERY_MS);
  let polledNow = 0;
  for (const code of codes) {
    await queue.upsertJobScheduler(
      `trends-rss-${code}`,
      { every: TRENDS_POLL_EVERY_MS },
      { name: "poll", data: { country: code }, opts: trendsJobOptions },
    );
    const last = polls.get(code);
    if (!last || now().getTime() - last.getTime() >= TRENDS_POLL_EVERY_MS) {
      await queue.add(
        "poll",
        { country: code },
        { ...trendsJobOptions, jobId: `trends-rss-${code}-h${hour}` },
      );
      polledNow++;
    }
  }
  return { countries: codes.size, polledNow };
}

/**
 * X trends (only with X_BEARER_TOKEN): one scheduler per targeted country X
 * publishes trends for, every 3 hours, plus an immediate poll where the last
 * one is older than that. Countries nobody targets lose their scheduler.
 */
export async function reconcileXTrends(
  db: Db,
  queue: Queue<TrendsRssPayload>,
  now: () => Date = () => new Date(),
) {
  const targeted = await db
    .select({ code: sql<string>`distinct unnest(${schema.userPreferences.targetCountries})` })
    .from(schema.userPreferences);
  const codes = new Set(targeted.map((t) => t.code).filter((c) => X_WOEIDS[c] !== undefined));
  for (const s of await queue.getJobSchedulers()) {
    const code = s.key.replace(/^x-trends-/, "");
    if (s.key.startsWith("x-trends-") && !codes.has(code)) await queue.removeJobScheduler(s.key);
  }
  const last = new Map(
    (
      await db
        .select({
          country: schema.trends.country,
          at: sql<string>`max(${schema.trends.lastSeenAt})`,
        })
        .from(schema.trends)
        .where(eq(schema.trends.source, X_SOURCE))
        .groupBy(schema.trends.country)
    ).map((r) => [r.country, new Date(r.at).getTime()]),
  );
  const slot = Math.floor(now().getTime() / X_TRENDS_POLL_EVERY_MS);
  let polledNow = 0;
  for (const code of codes) {
    await queue.upsertJobScheduler(
      `x-trends-${code}`,
      { every: X_TRENDS_POLL_EVERY_MS },
      { name: "poll", data: { country: code }, opts: trendsJobOptions },
    );
    const at = last.get(code);
    if (at === undefined || now().getTime() - at >= X_TRENDS_POLL_EVERY_MS) {
      await queue.add(
        "poll",
        { country: code },
        { ...trendsJobOptions, jobId: `x-trends-${code}-s${slot}` },
      );
      polledNow++;
    }
  }
  return { countries: codes.size, polledNow };
}

/**
 * Free trend sources (Wikipedia, Mastodon, YouTube with a key) for the Trends
 * page's countries and every targeted one, each at its own pace, plus an
 * immediate poll where a source has nothing recent for a country.
 */
export async function reconcileSocialTrends(
  db: Db,
  queue: Queue<SocialTrendsPayload>,
  {
    youtubeApiKey,
    now = () => new Date(),
  }: { youtubeApiKey?: string | undefined; now?: () => Date } = {},
) {
  const targeted = await db
    .select({ code: sql<string>`distinct unnest(${schema.userPreferences.targetCountries})` })
    .from(schema.userPreferences);
  const countries = new Set<string>([
    ...TREND_COUNTRIES.map((c) => c.code),
    ...targeted.map((t) => t.code),
  ]);
  const wanted = new Set<string>();
  for (const source of socialTrendSource.options) {
    for (const country of countries) {
      if (socialSourceCovers(source, country, { youtubeApiKey }))
        wanted.add(`${source}-${country}`);
    }
  }
  for (const s of await queue.getJobSchedulers()) {
    if (!wanted.has(s.key.replace(/^social-/, ""))) await queue.removeJobScheduler(s.key);
  }
  const last = new Map(
    (
      await db
        .select({
          key: sql<string>`${schema.trends.source} || '-' || ${schema.trends.country}`,
          at: sql<string>`max(${schema.trends.lastSeenAt})`,
        })
        .from(schema.trends)
        .where(inArray(schema.trends.source, [...socialTrendSource.options]))
        .groupBy(schema.trends.source, schema.trends.country)
    ).map((r) => [r.key, new Date(r.at).getTime()]),
  );
  const t = now().getTime();
  let polledNow = 0;
  for (const key of wanted) {
    const [source, country] = key.split("-") as [SocialTrendSource, string];
    const { pollEveryMs } = SOCIAL_TREND_SOURCES[source];
    const data = { source, country };
    await queue.upsertJobScheduler(
      `social-${key}`,
      { every: pollEveryMs },
      { name: "poll", data, opts: trendsJobOptions },
    );
    const at = last.get(key);
    if (at === undefined || t - at >= pollEveryMs) {
      const slot = Math.floor(t / pollEveryMs);
      await queue.add("poll", data, { ...trendsJobOptions, jobId: `social-${key}-s${slot}` });
      polledNow++;
    }
  }
  return { polls: wanted.size, polledNow };
}

/**
 * Country context for targeted countries: holidays weekly, and politics and
 * crisis news every 3 hours, plus an immediate refresh where it's missing or
 * stale. The queue's worker is rate-limited for GDELT.
 */
export async function reconcileCountryContext(
  db: Db,
  queue: Queue<CountryContextPayload>,
  now: () => Date = () => new Date(),
) {
  const targeted = await db
    .select({ code: sql<string>`distinct unnest(${schema.userPreferences.targetCountries})` })
    .from(schema.userPreferences);
  const codes = new Set(targeted.map((t) => t.code));
  for (const s of await queue.getJobSchedulers()) {
    const code = s.key.split("-")[1] ?? "";
    if (!codes.has(code)) await queue.removeJobScheduler(s.key);
  }
  const latest = async (
    table: typeof schema.publicHolidays | typeof schema.newsEvents,
    extra?: ReturnType<typeof eq>,
  ) =>
    new Map(
      (
        await db
          .select({ country: table.country, at: sql<string>`max(${table.fetchedAt})` })
          .from(table)
          .where(extra)
          .groupBy(table.country)
      ).map((r) => [r.country, new Date(r.at).getTime()]),
    );
  const holidays = await latest(schema.publicHolidays);
  const news = {
    politics: await latest(schema.newsEvents, eq(schema.newsEvents.category, "politics")),
    crisis: await latest(schema.newsEvents, eq(schema.newsEvents.category, "crisis")),
  };
  const t = now().getTime();
  let queuedNow = 0;
  const due = (last: number | undefined, every: number) => last === undefined || t - last >= every;
  for (const code of codes) {
    const holidayJob = { kind: "holidays" as const, country: code };
    await queue.upsertJobScheduler(
      `ctx-${code}-holidays`,
      { every: HOLIDAYS_REFRESH_EVERY_MS },
      { name: "holidays", data: holidayJob, opts: trendsJobOptions },
    );
    if (due(holidays.get(code), HOLIDAYS_REFRESH_EVERY_MS)) {
      const slot = Math.floor(t / HOLIDAYS_REFRESH_EVERY_MS);
      await queue.add("holidays", holidayJob, {
        ...trendsJobOptions,
        jobId: `ctx-${code}-holidays-s${slot}`,
      });
      queuedNow++;
    }
    for (const category of ["politics", "crisis"] as const) {
      const job = { kind: "news" as const, country: code, category };
      await queue.upsertJobScheduler(
        `ctx-${code}-${category}`,
        { every: NEWS_REFRESH_EVERY_MS },
        { name: "news", data: job, opts: newsJobOptions },
      );
      if (due(news[category].get(code), NEWS_REFRESH_EVERY_MS)) {
        const slot = Math.floor(t / NEWS_REFRESH_EVERY_MS);
        await queue.add("news", job, {
          ...newsJobOptions,
          jobId: `ctx-${code}-${category}-s${slot}`,
        });
        queuedNow++;
      }
    }
  }
  return { countries: codes.size, queuedNow };
}

/** A daily audience sync per connected Instagram or YouTube account. */
export async function reconcileAudience(db: Db, queue: Queue<AudienceSyncPayload>) {
  const rows = await db
    .select({ id: schema.audienceConnections.id })
    .from(schema.audienceConnections);
  const ids = new Set(rows.map((r) => r.id));
  for (const s of await queue.getJobSchedulers()) {
    const id = s.key.replace(/^audience-/, "");
    if (s.key.startsWith("audience-") && !ids.has(id)) await queue.removeJobScheduler(s.key);
  }
  for (const id of ids) {
    await queue.upsertJobScheduler(
      `audience-${id}`,
      { every: AUDIENCE_SYNC_EVERY_MS },
      { name: "sync", data: { connectionId: id }, opts: trendsJobOptions },
    );
  }
  return { connections: ids.size };
}

/**
 * GDELT is often overloaded and answers 429 even to one request every few
 * seconds, so news jobs retry more, and further apart, within their 3-hour slot.
 */
export const newsJobOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 5 * 60_000 },
  removeOnComplete: { age: 24 * 3600, count: 500 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

export const trendsJobOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 2 * 60_000 },
  removeOnComplete: { age: 24 * 3600, count: 500 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

/** Delayed metric-snapshot jobs, one per post and day; ids make re-adding a no-op. */
export function metricSnapshotEnqueuer(
  queue: Queue<MetricSnapshotPayload>,
  now: () => Date = () => new Date(),
) {
  return async (jobs: MetricSnapshotJob[]) => {
    await queue.addBulk(
      jobs.map(({ runAt, jobId, ...data }) => ({
        name: "snapshot",
        data,
        opts: {
          jobId,
          delay: Math.max(0, runAt.getTime() - now().getTime()),
          attempts: 3,
          backoff: { type: "exponential", delay: 5 * 60_000 },
          // Kept past the 8-day window, so a re-add while it's pending or done is ignored.
          removeOnComplete: { age: 10 * 24 * 3600 },
          removeOnFail: { age: 10 * 24 * 3600 },
        },
      })),
    );
  };
}

/** Weekly model training, Sunday 02:00 UTC (consumed by services/ml). */
export async function reconcileTraining(queue: Queue<TrainPayload>) {
  await queue.upsertJobScheduler(
    "train-weekly",
    { pattern: "0 2 * * 0", tz: "UTC" },
    {
      name: "train",
      data: { triggeredBy: "schedule" },
      opts: { attempts: 1, removeOnComplete: { count: 20 }, removeOnFail: { count: 20 } },
    },
  );
}

/** Nightly database backup at 03:00 UTC (after Sunday's 02:00 training). */
export async function reconcileBackups(queue: Queue<Record<string, never>>) {
  await queue.upsertJobScheduler(
    "db-backup-daily",
    { pattern: "0 3 * * *", tz: "UTC" },
    {
      name: "backup",
      data: {},
      opts: {
        attempts: 3,
        backoff: { type: "fixed", delay: 10 * 60_000 },
        removeOnComplete: { count: 30 },
        removeOnFail: { count: 30 },
      },
    },
  );
}

/** The nightly benchmark rebuild (04:00 UTC). */
export async function reconcileBenchmarks(queue: Queue<Record<string, never>>) {
  await queue.upsertJobScheduler(
    "benchmarks-daily",
    { pattern: BENCHMARKS_CRON, tz: "UTC" },
    {
      name: "rebuild",
      data: {},
      opts: {
        attempts: 2,
        backoff: { type: "fixed", delay: 10 * 60_000 },
        removeOnComplete: { count: 30 },
        removeOnFail: { count: 30 },
      },
    },
  );
}

/** Posts re-forecast per tick when the rules change (the rest follow on later ticks). */
const RULES_REFRESH_BATCH = 200;

/**
 * Re-forecast unsent posts whose latest default forecast predates
 * FORECAST_RULES_SINCE, so a change to the forecasting rules reaches posts
 * nobody edits. One job per post per rules date (the job id), and a post
 * drops out once it has a newer forecast.
 */
export async function reconcileForecastRules(
  db: Db,
  queue: Queue<ForecastPayload>,
  since: string = FORECAST_RULES_SINCE,
): Promise<number> {
  const p = schema.posts;
  const f = schema.forecasts;
  const at = new Date(since);
  const stale = await db
    .select({ id: p.id })
    .from(p)
    .where(
      and(
        inArray(p.status, [...POST_STATUS_GROUPS.draft, ...POST_STATUS_GROUPS.scheduled]),
        isNull(p.deletedAt),
        isNull(p.sentAt),
        exists(
          db
            .select({ one: sql`1` })
            .from(f)
            .where(and(eq(f.postId, p.id), eq(f.requestedBy, "system"))),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(f)
            .where(
              and(
                eq(f.postId, p.id),
                eq(f.requestedBy, "system"),
                sql`${f.createdAt} >= ${at.toISOString()}::timestamptz`,
              ),
            ),
        ),
      ),
    )
    .limit(RULES_REFRESH_BATCH);
  if (!stale.length) return 0;
  await queue.addBulk(
    stale.map(({ id }) => ({
      name: "forecast",
      data: { postId: id, reason: "changed" as const },
      opts: {
        jobId: `rules-${since.replace(/[^0-9]/g, "")}-${id}`,
        attempts: 3,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: { age: 7 * 24 * 3600 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    })),
  );
  return stale.length;
}

const alertSchedulerId = (alertId: string) => `alert-${alertId}`;

/**
 * Alerts: end the ones whose post went out, was deleted or moved past the
 * alert's end (or whose end passed), then keep one `alert-check` scheduler
 * per active alert at its interval and remove the rest. Idempotent.
 */
export async function reconcileAlerts(
  db: Db,
  queue: Queue<AlertCheckPayload>,
  now: () => Date = () => new Date(),
): Promise<{ ended: number; scheduled: number; purged: number }> {
  const a = schema.alerts;
  const p = schema.posts;
  const at = now();
  const live = await db
    .select({
      id: a.id,
      userId: a.userId,
      status: a.status,
      intervalMinutes: a.intervalMinutes,
      endsAt: a.endsAt,
      postStatus: p.status,
      deletedAt: p.deletedAt,
      sentAt: p.sentAt,
      dueAt: p.dueAt,
    })
    .from(a)
    .innerJoin(p, eq(p.id, a.postId))
    .where(sql`${a.status} <> 'ended'`);

  let ended = 0;
  const active = new Map<string, number>();
  for (const r of live) {
    // Without a set end, an alert follows its post's time (a reschedule moves it too).
    const end = r.endsAt ?? r.dueAt;
    const reason = r.deletedAt
      ? "deleted"
      : r.postStatus === "sent" || r.sentAt
        ? "sent"
        : end && end <= at
          ? "expired"
          : null;
    if (reason) {
      await db.update(a).set({ status: "ended", endedReason: reason }).where(eq(a.id, r.id));
      await db
        .insert(schema.alertEvents)
        .values({ alertId: r.id, userId: r.userId, kind: "ended", data: { reason }, at });
      ended++;
      continue;
    }
    if (r.status === "active") active.set(r.id, r.intervalMinutes);
  }

  // Ended alerts (and their checks and events) go 7 days after they end.
  const purged = await db
    .delete(a)
    .where(
      and(
        eq(a.status, "ended"),
        sql`${a.updatedAt} < ${new Date(at.getTime() - 7 * 86_400_000).toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: a.id });

  for (const s of await queue.getJobSchedulers()) {
    const id = s.key.startsWith("alert-") ? s.key.slice("alert-".length) : null;
    if (id && !active.has(id)) await queue.removeJobScheduler(s.key);
  }
  for (const [id, minutes] of active) {
    await queue.upsertJobScheduler(
      alertSchedulerId(id),
      { every: minutes * 60_000 },
      {
        name: "check",
        data: { alertId: id },
        opts: {
          attempts: 2,
          backoff: { type: "fixed", delay: 30_000 },
          removeOnComplete: { age: 24 * 3600, count: 500 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      },
    );
  }
  return { ended, scheduled: active.size, purged: purged.length };
}
