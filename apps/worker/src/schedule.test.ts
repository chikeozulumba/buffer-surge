import { randomUUID } from "node:crypto";
import { schema } from "@surge/db";
import {
  type AlertCheckPayload,
  type BufferSyncPayload,
  type ForecastPayload,
  forecastPayload,
  type MetricSnapshotPayload,
  QUEUES,
  type TrainPayload,
} from "@surge/shared";
import { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { snapshotJobsFor } from "./metric-snapshot.ts";
import { createRedis } from "./redis.ts";
import {
  BUFFER_SYNC_EVERY_MS,
  forecastEnqueuer,
  metricSnapshotEnqueuer,
  recheckEnqueuer,
  reconcileAlerts,
  reconcileBufferSync,
  reconcileForecastRules,
  reconcileTraining,
} from "./schedule.ts";
import { cleanup, createConnection, createTestDb } from "./test-utils.ts";

const { db, sql } = createTestDb();
const connection = createRedis(process.env.REDIS_URL ?? "redis://localhost:6379");
const prefix = `surge-test-${randomUUID().slice(0, 8)}`;
const syncQueue = new Queue<BufferSyncPayload>(QUEUES.bufferSync, { connection, prefix });
const forecastQueue = new Queue<ForecastPayload>(QUEUES.forecast, { connection, prefix });
const metricQueue = new Queue<MetricSnapshotPayload>(QUEUES.metricSnapshot, { connection, prefix });
const trainQueue = new Queue<TrainPayload>(QUEUES.train, { connection, prefix });
const alertQueue = new Queue<AlertCheckPayload>(QUEUES.alertCheck, { connection, prefix });

afterAll(async () => {
  await syncQueue.obliterate({ force: true });
  await forecastQueue.obliterate({ force: true });
  await metricQueue.obliterate({ force: true });
  await trainQueue.obliterate({ force: true });
  await alertQueue.obliterate({ force: true });
  await Promise.all([
    syncQueue.close(),
    forecastQueue.close(),
    metricQueue.close(),
    trainQueue.close(),
    alertQueue.close(),
  ]);
  connection.disconnect();
  await cleanup(db);
  await sql.end();
});

describe("reconcileBufferSync", () => {
  it("schedules every connection every 15 minutes and starts a first sync once", async () => {
    const { accountId } = await createConnection(db);
    await reconcileBufferSync(db, syncQueue);
    await reconcileBufferSync(db, syncQueue);

    const scheduler = await syncQueue.getJobScheduler(`buffer-sync-${accountId}`);
    expect(scheduler).toMatchObject({ every: BUFFER_SYNC_EVERY_MS });
    const first = await syncQueue.getJob(`first-${accountId}`);
    expect(first?.data).toEqual({ connectionId: accountId });

    // Signed-out (deleted) connections lose their scheduler.
    await db.delete(schema.account).where(eq(schema.account.id, accountId));
    await reconcileBufferSync(db, syncQueue);
    expect(await syncQueue.getJobScheduler(`buffer-sync-${accountId}`)).toBeUndefined();
  });
});

describe("forecastEnqueuer", () => {
  it("adds one job per post and content hash", async () => {
    const enqueue = forecastEnqueuer(forecastQueue);
    const postId = randomUUID();
    const job = { postId, reason: "new" as const, contentHash: "a".repeat(64) };
    await enqueue([job]);
    await enqueue([job]);
    await enqueue([{ ...job, reason: "changed", contentHash: "b".repeat(64) }]);

    const jobs = await forecastQueue.getJobs(["waiting", "delayed", "prioritized"]);
    expect(jobs.map((j) => j.data).filter((d) => d.postId === postId)).toEqual(
      expect.arrayContaining([
        { postId, reason: "new" },
        { postId, reason: "changed" },
      ]),
    );
    expect(jobs.filter((j) => j.data.postId === postId)).toHaveLength(2);
  });
});

describe("reconcileForecastRules", () => {
  it("re-forecasts unsent posts whose forecast predates the rules, once", async () => {
    const { userId } = await createConnection(db);
    const [channel] = await db
      .insert(schema.bufferChannels)
      .values({
        userId,
        bufferChannelId: randomUUID(),
        organizationId: "o",
        name: "s",
        service: "instagram",
      })
      .returning();
    const post = async (status: string, sentAt: Date | null = null) => {
      const [p] = await db
        .insert(schema.posts)
        .values({
          userId,
          channelId: channel?.id ?? "",
          bufferPostId: randomUUID(),
          organizationId: "o",
          status,
          service: "instagram",
          text: status,
          contentHash: "h",
          sentAt,
          bufferCreatedAt: new Date(),
          bufferUpdatedAt: new Date(),
        })
        .returning();
      return p?.id ?? "";
    };
    const forecast = (postId: string, createdAt: Date) => ({
      postId,
      userId,
      contentHash: "h",
      reason: "new",
      modelVersion: "baseline-v1",
      method: "service-prior",
      targetMetric: "impressions",
      days: [],
      drivers: [],
      explanation: "",
      topics: [],
      llmMode: "offline",
      createdAt,
    });
    const since = "2099-01-01T00:00:00Z"; // after every forecast in the test database
    const old = new Date("2026-11-01T00:00:00Z");
    const stale = await post("scheduled");
    const draft = await post("draft");
    const sent = await post("sent", old);
    const unforecast = await post("draft");
    await db
      .insert(schema.forecasts)
      .values([forecast(stale, old), forecast(draft, old), forecast(sent, old)]);
    void unforecast;

    const first = await reconcileForecastRules(db, forecastQueue, since);
    expect(first).toBeGreaterThanOrEqual(2);
    const ids = (await forecastQueue.getJobs(["waiting", "delayed", "prioritized"])).map(
      (j) => j.id,
    );
    expect(ids).toEqual(
      expect.arrayContaining([`rules-20990101000000-${stale}`, `rules-20990101000000-${draft}`]),
    );
    expect(ids).not.toContain(`rules-20990101000000-${sent}`);
    expect(ids).not.toContain(`rules-20990101000000-${unforecast}`);
    // Running again adds nothing new for these posts.
    await reconcileForecastRules(db, forecastQueue, since);
    const again = (await forecastQueue.getJobs(["waiting", "delayed", "prioritized"])).filter(
      (j) => j.data.postId === stale,
    );
    expect(again).toHaveLength(1);
    expect(again[0]?.data).toEqual({ postId: stale, reason: "changed" });
    // A newer forecast takes the post out.
    await db.insert(schema.forecasts).values(forecast(stale, new Date("2099-02-01T00:00:00Z")));
    await forecastQueue.obliterate({ force: true });
    await reconcileForecastRules(db, forecastQueue, since);
    const after = (await forecastQueue.getJobs(["waiting", "delayed", "prioritized"])).map(
      (j) => j.data.postId,
    );
    expect(after).not.toContain(stale);
    expect(after).toContain(draft);
  });
});

describe("reconcileAlerts", () => {
  it("schedules active alerts at their interval and ends ones whose post is done", async () => {
    const { userId } = await createConnection(db);
    const [channel] = await db
      .insert(schema.bufferChannels)
      .values({
        userId,
        bufferChannelId: randomUUID(),
        organizationId: "o",
        name: "s",
        service: "instagram",
      })
      .returning();
    const now = new Date("2026-11-11T12:00:00Z");
    const post = async (status: string, dueAt: Date | null, deleted = false) => {
      const [p] = await db
        .insert(schema.posts)
        .values({
          userId,
          channelId: channel?.id ?? "",
          bufferPostId: randomUUID(),
          organizationId: "o",
          status,
          service: "instagram",
          text: status,
          contentHash: "h",
          dueAt,
          sentAt: status === "sent" ? dueAt : null,
          deletedAt: deleted ? now : null,
          bufferCreatedAt: now,
          bufferUpdatedAt: now,
        })
        .returning();
      return p?.id ?? "";
    };
    const alert = async (postId: string, status = "active", endsAt: Date | null = null) => {
      const [a] = await db
        .insert(schema.alerts)
        .values({
          userId,
          postId,
          status,
          intervalMinutes: 60,
          countries: ["GB"],
          sources: ["google"],
          endsAt,
        })
        .returning();
      return a?.id ?? "";
    };
    const later = new Date(now.getTime() + 86_400_000);
    const watching = await alert(await post("scheduled", later));
    const paused = await alert(await post("scheduled", later), "paused");
    const sent = await alert(await post("sent", new Date(now.getTime() - 3_600_000)));
    const deleted = await alert(await post("scheduled", later, true));
    const expired = await alert(
      await post("scheduled", later),
      "active",
      new Date(now.getTime() - 60_000),
    );
    const pastDue = await alert(await post("scheduled", new Date(now.getTime() - 60_000)));

    const result = await reconcileAlerts(db, alertQueue, () => now);
    expect(result.ended).toBeGreaterThanOrEqual(4);
    const status = async (id: string) =>
      (await db.select().from(schema.alerts).where(eq(schema.alerts.id, id)))[0];
    expect((await status(sent))?.endedReason).toBe("sent");
    expect((await status(deleted))?.endedReason).toBe("deleted");
    expect((await status(expired))?.endedReason).toBe("expired");
    expect((await status(pastDue))?.endedReason).toBe("expired");
    expect((await status(watching))?.status).toBe("active");
    expect((await status(paused))?.status).toBe("paused");
    expect(await alertQueue.getJobScheduler(`alert-${watching}`)).toMatchObject({
      every: 3_600_000,
    });
    expect(await alertQueue.getJobScheduler(`alert-${paused}`)).toBeUndefined();
    expect(await alertQueue.getJobScheduler(`alert-${sent}`)).toBeUndefined();
    const ended = await db
      .select()
      .from(schema.alertEvents)
      .where(eq(schema.alertEvents.alertId, sent));
    expect(ended.map((e) => [e.kind, e.data])).toEqual([["ended", { reason: "sent" }]]);
    // Ended a week ago: deleted with its history.
    const old = await alert(await post("sent", new Date(now.getTime() - 9 * 86_400_000)), "ended");
    await db
      .update(schema.alerts)
      .set({ updatedAt: new Date(now.getTime() - 8 * 86_400_000) })
      .where(eq(schema.alerts.id, old));
    const purge = await reconcileAlerts(db, alertQueue, () => now);
    expect(purge.purged).toBeGreaterThanOrEqual(1);
    expect(await status(old)).toBeUndefined();
    expect((await status(sent))?.status).toBe("ended"); // ended today: kept
    // Pausing removes the scheduler on the next pass.
    await db.update(schema.alerts).set({ status: "paused" }).where(eq(schema.alerts.id, watching));
    await reconcileAlerts(db, alertQueue, () => now);
    expect(await alertQueue.getJobScheduler(`alert-${watching}`)).toBeUndefined();
  });
});

describe("recheckEnqueuer", () => {
  it("delays a re-check to 30 minutes before the due time, once per due time", async () => {
    const now = new Date("2026-11-03T12:00:00Z");
    const postId = randomUUID();
    const dueAt = new Date("2026-11-03T18:00:00Z");
    const enqueue = recheckEnqueuer(forecastQueue, () => now);
    await enqueue([{ postId, dueAt, leadMinutes: 30 }]);
    await enqueue([{ postId, dueAt, leadMinutes: 30 }]);
    await enqueue([{ postId, dueAt: new Date("2026-11-04T09:00:00Z"), leadMinutes: 30 }]);
    // A different lead for the same due time is a separate job, an hour before.
    await enqueue([{ postId, dueAt, leadMinutes: 60 }]);

    const delayed = (await forecastQueue.getJobs(["delayed"])).filter(
      (j) => j.data.postId === postId,
    );
    expect(delayed).toHaveLength(3);
    const first = delayed.find(
      (j) => j.data.dueAt === dueAt.toISOString() && j.data.leadMinutes === 30,
    );
    const hourBefore = delayed.find((j) => j.data.leadMinutes === 60);
    expect(hourBefore?.opts.delay).toBe(5 * 3_600_000);
    expect(first?.data).toEqual({
      postId,
      reason: "pre-publish-recheck",
      dueAt: "2026-11-03T18:00:00.000Z",
      leadMinutes: 30,
    });
    expect(first?.opts.delay).toBe(5.5 * 3_600_000);
    expect(forecastPayload.safeParse(first?.data).success).toBe(true);
  });
});

describe("metricSnapshotEnqueuer", () => {
  it("queues each day as a delayed job, once", async () => {
    const now = new Date("2026-11-03T12:00:00Z");
    const postId = randomUUID();
    const jobs = snapshotJobsFor(postId, new Date("2026-11-03T11:00:00Z"), now);
    const enqueue = metricSnapshotEnqueuer(metricQueue, () => now);
    await enqueue(jobs);
    await enqueue(jobs);

    const delayed = (await metricQueue.getJobs(["delayed"])).filter(
      (j) => j.data.postId === postId,
    );
    expect(delayed).toHaveLength(8);
    const day0 = delayed.find((j) => j.data.day === 0);
    expect(day0?.data).toEqual({ postId, day: 0 });
    expect(day0?.opts.delay).toBe(23 * 3_600_000);
  });
});

describe("reconcileTraining", () => {
  it("schedules training weekly on Sunday at 02:00 UTC", async () => {
    await reconcileTraining(trainQueue);
    await reconcileTraining(trainQueue);
    const schedulers = await trainQueue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({ key: "train-weekly", pattern: "0 2 * * 0", tz: "UTC" });
  });
});
