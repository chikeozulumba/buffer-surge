import { schema } from "@surge/db";
import { and, asc, eq } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { syncBufferConnection } from "./buffer-sync.ts";
import { createTokenManager } from "./buffer-tokens.ts";
import { createFakeBuffer, type FakeBuffer, FIXTURE_NOW, SENT_METRICS } from "./fixtures/buffer.ts";
import {
  captureTime,
  type MetricSnapshotJob,
  snapshotJobsFor,
  takeMetricSnapshot,
} from "./metric-snapshot.ts";
import { cleanup, createConnection, createTestDb, TEST_CLIENT, TEST_SECRET } from "./test-utils.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const server = setupServer();
const { db, sql } = createTestDb();
let buffer: FakeBuffer;
let snapshots: MetricSnapshotJob[];
let clock: Date;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  buffer = createFakeBuffer();
  server.resetHandlers(...buffer.handlers);
  snapshots = [];
  clock = FIXTURE_NOW;
});
afterAll(async () => {
  server.close();
  await cleanup(db);
  await sql.end();
});

const deps = () => ({
  db,
  sql,
  // Tokens never expire in these tests' simulated week.
  tokens: createTokenManager({ db, secret: TEST_SECRET, ...TEST_CLIENT, now: () => FIXTURE_NOW }),
  enqueueForecasts: async () => {},
  enqueueRechecks: async () => {},
  enqueueMetricSnapshots: async (jobs: MetricSnapshotJob[]) => {
    snapshots.push(...jobs);
  },
  now: () => clock,
});

async function postId(userId: string, bufferPostId: string) {
  const [p] = await db
    .select()
    .from(schema.posts)
    .where(and(eq(schema.posts.userId, userId), eq(schema.posts.bufferPostId, bufferPostId)));
  if (!p) throw new Error(`no post ${bufferPostId}`);
  return p;
}

describe("snapshotJobsFor", () => {
  const sentAt = new Date("2026-11-01T10:00:00Z");

  it("schedules the end of days 0–7 that haven't passed", () => {
    const jobs = snapshotJobsFor("p1", sentAt, new Date("2026-11-02T16:00:00Z"));
    expect(jobs.map((j) => j.day)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(jobs[0]?.runAt).toEqual(new Date("2026-11-03T10:00:00Z"));
    expect(jobs.at(-1)?.runAt).toEqual(new Date("2026-11-09T10:00:00Z"));
    expect(jobs[0]?.jobId).toBe(`metric-p1-${sentAt.getTime()}-d1`);
    expect(jobs.every((j) => !j.jobId.includes(":"))).toBe(true);
  });

  it("still takes a capture that passed less than an hour ago", () => {
    const jobs = snapshotJobsFor("p1", sentAt, new Date("2026-11-02T10:30:00Z"));
    expect(jobs.map((j) => j.day)[0]).toBe(0);
  });

  it("schedules nothing once day 7 is over", () => {
    expect(snapshotJobsFor("p1", sentAt, new Date("2026-11-10T12:00:00Z"))).toEqual([]);
  });
});

describe("buffer-sync and metrics", () => {
  it("reads metrics for recently sent posts and schedules their snapshots once", async () => {
    const { userId, accountId } = await createConnection(db);
    const first = await syncBufferConnection(deps(), accountId);
    expect(first).toMatchObject({ status: "ok", metricsUpdated: 1, snapshotsScheduled: 7 });

    const sent = await postId(userId, "p_sent");
    expect(sent.metrics).toEqual(SENT_METRICS);
    expect(sent.metricsSyncedAt).toEqual(FIXTURE_NOW);
    expect(sent.snapshotsScheduledFor).toEqual(sent.sentAt);
    // p_sent went out 30 h ago: day 0 ended 6 h ago, so days 1–7.
    expect(snapshots.map((j) => [j.postId, j.day])).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((d) => [sent.id, d]),
    );
    // The 40-day-old post gets neither metrics nor snapshots.
    expect((await postId(userId, "p_old")).metrics).toBeNull();

    snapshots = [];
    const second = await syncBufferConnection(deps(), accountId);
    expect(second).toMatchObject({ snapshotsScheduled: 0 });
    expect(snapshots).toEqual([]);
  });

  it("spends no extra Buffer read when nothing was sent in the last 8 days", async () => {
    const { accountId } = await createConnection(db);
    buffer.state.posts = buffer.state.posts.filter((p) => p.id !== "p_sent");
    const result = await syncBufferConnection(deps(), accountId);
    expect(result).toMatchObject({ metricsUpdated: 0, snapshotsScheduled: 0 });
    expect(buffer.state.graphql.some((g) => g.query.startsWith("query SentPostMetrics"))).toBe(
      false,
    );
  });

  it("reads older sent posts' results once a day", async () => {
    const { userId, accountId } = await createConnection(db, { metricsBackfilledAt: null });
    const old = buffer.state.posts.find((p) => p.id === "p_old");
    if (old) old.metrics = SENT_METRICS;
    const metricReads = () =>
      buffer.state.graphql.filter((g) => g.query.startsWith("query SentPostMetrics")).length;

    const first = await syncBufferConnection(deps(), accountId);
    expect(first).toMatchObject({ status: "ok", metricsBackfill: { read: 2, withMetrics: 2 } });
    expect((await postId(userId, "p_old")).metrics).toEqual(SENT_METRICS);
    const [state] = await db
      .select()
      .from(schema.bufferSyncState)
      .where(eq(schema.bufferSyncState.accountId, accountId));
    expect(state?.metricsBackfilledAt?.getTime()).toBe(FIXTURE_NOW.getTime());

    // Within the day: no second backfill read.
    const reads = metricReads();
    const again = await syncBufferConnection(deps(), accountId);
    expect(again).toMatchObject({ status: "ok", metricsBackfill: null });
    expect(metricReads() - reads).toBeLessThanOrEqual(1); // at most the 8-day window's own read
  });

  it("keeps syncing posts when the metrics read fails", async () => {
    const { userId, accountId } = await createConnection(db);
    buffer.state.metricsFail = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await syncBufferConnection(deps(), accountId);
    expect(result).toMatchObject({ status: "ok", created: 4, metricsUpdated: 0 });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    expect((await postId(userId, "p_sent")).metrics).toBeNull();
  });
});

describe("takeMetricSnapshot", () => {
  it("fills post_metrics_daily for days 0–7 as the week goes by", async () => {
    const { userId, accountId } = await createConnection(db);
    // A post that went out an hour ago, so all eight snapshots lie ahead.
    const sentAt = new Date(FIXTURE_NOW.getTime() - HOUR);
    buffer.state.posts = [
      {
        id: "p_fresh",
        channelId: "ch_ig",
        channelService: "instagram",
        status: "sent",
        text: "Fresh off the press",
        dueAt: sentAt.toISOString(),
        sentAt: sentAt.toISOString(),
        createdAt: new Date(sentAt.getTime() - DAY).toISOString(),
        updatedAt: sentAt.toISOString(),
        externalLink: null,
        assets: [],
        tags: [],
        metrics: [],
        metricsUpdatedAt: null,
      },
    ];
    const fresh = buffer.state.posts[0];
    if (!fresh) throw new Error("fixture");

    await syncBufferConnection(deps(), accountId);
    expect(snapshots.map((j) => j.day)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const id = (await postId(userId, "p_fresh")).id;

    for (const job of snapshots) {
      // Ten minutes before each capture, a sync picks up Buffer's latest numbers.
      clock = new Date(captureTime(sentAt, job.day).getTime() - 10 * 60_000);
      fresh.metrics = [
        { name: "impressions", type: "impressions", unit: "count", value: 1000 * (job.day + 1) },
        { name: "likes", type: "likes", unit: "count", value: 40 * (job.day + 1) },
      ];
      fresh.metricsUpdatedAt = clock.toISOString();
      await syncBufferConnection(deps(), accountId);

      clock = job.runAt;
      expect(await takeMetricSnapshot({ db, now: () => clock }, job)).toEqual({
        status: "written",
        metrics: 2,
      });
    }

    const rows = await db
      .select()
      .from(schema.postMetricsDaily)
      .where(eq(schema.postMetricsDaily.postId, id))
      .orderBy(asc(schema.postMetricsDaily.day), asc(schema.postMetricsDaily.metric));
    expect(rows).toHaveLength(16);
    const impressions = rows.filter((r) => r.metric === "impressions");
    expect(impressions.map((r) => [r.day, r.value])).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map((d) => [d, 1000 * (d + 1)]),
    );
    expect(impressions[3]?.capturedAt).toEqual(captureTime(sentAt, 3));
    expect(impressions[3]?.syncedAt).toEqual(new Date(captureTime(sentAt, 3).getTime() - 600_000));
    expect(impressions.every((r) => r.userId === userId && r.unit === "count")).toBe(true);

    // Re-running a day overwrites it rather than adding rows.
    const day7 = snapshots.at(-1);
    if (!day7) throw new Error("no day 7");
    await takeMetricSnapshot({ db, now: () => clock }, day7);
    const again = await db
      .select()
      .from(schema.postMetricsDaily)
      .where(eq(schema.postMetricsDaily.postId, id));
    expect(again).toHaveLength(16);
  });

  it("skips posts that aren't sent, are gone, or have no metrics yet", async () => {
    const { userId, accountId } = await createConnection(db);
    buffer.state.posts = buffer.state.posts.map((p) =>
      p.id === "p_sent" ? { ...p, metrics: [] } : p,
    );
    await syncBufferConnection(deps(), accountId);

    const draft = await postId(userId, "p_draft");
    expect(await takeMetricSnapshot({ db }, { postId: draft.id, day: 0 })).toEqual({
      status: "skipped",
      reason: "not_sent",
    });
    const sent = await postId(userId, "p_sent");
    expect(await takeMetricSnapshot({ db }, { postId: sent.id, day: 1 })).toEqual({
      status: "skipped",
      reason: "no_metrics",
    });
    expect(
      await takeMetricSnapshot({ db }, { postId: "00000000-0000-4000-8000-000000000000", day: 0 }),
    ).toEqual({ status: "skipped", reason: "missing" });
  });
});
