import { schema } from "@surge/db";
import { eq } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { STRUCTURE_TTL_MS, syncBufferConnection } from "./buffer-sync.ts";
import { createTokenManager } from "./buffer-tokens.ts";
import { CHANNELS, createFakeBuffer, type FakeBuffer, FIXTURE_NOW } from "./fixtures/buffer.ts";
import { metricsReadDue } from "./metric-snapshot.ts";
import { syncDecision } from "./sync-cadence.ts";
import { cleanup, createConnection, createTestDb, TEST_CLIENT, TEST_SECRET } from "./test-utils.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;

const server = setupServer();
const { db, sql } = createTestDb();
let buffer: FakeBuffer;
let clock: Date;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  buffer = createFakeBuffer();
  server.resetHandlers(...buffer.handlers);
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
  tokens: createTokenManager({ db, secret: TEST_SECRET, ...TEST_CLIENT, now: () => FIXTURE_NOW }),
  enqueueForecasts: async () => {},
  enqueueRechecks: async () => {},
  enqueueMetricSnapshots: async () => {},
  now: () => clock,
});
const names = () => buffer.state.graphql.map((g) => g.query.split(/[\s({]/, 2)[1]);

describe("organization and channel reads", () => {
  it("re-reads them every 6 hours, not every sync", async () => {
    const { accountId } = await createConnection(db);
    await syncBufferConnection(deps(), accountId);
    buffer.state.graphql.length = 0;

    clock = new Date(FIXTURE_NOW.getTime() + HOUR);
    const result = await syncBufferConnection(deps(), accountId);
    expect(result).toMatchObject({ status: "ok", channels: 2, structureRefreshed: false });
    expect(names()).toEqual(["Posts"]);

    buffer.state.graphql.length = 0;
    clock = new Date(FIXTURE_NOW.getTime() + STRUCTURE_TTL_MS + MIN);
    await syncBufferConnection(deps(), accountId);
    expect(names()).toEqual(["Organizations", "Channels", "Posts"]);
  });

  it("reads channels at once when a post names one Surge hasn't seen", async () => {
    const { userId, accountId } = await createConnection(db);
    await syncBufferConnection(deps(), accountId);
    buffer.state.graphql.length = 0;

    CHANNELS.push({ ...CHANNELS[0], id: "ch_new", name: "new.channel" } as (typeof CHANNELS)[0]);
    try {
      buffer.state.posts.push({
        ...(buffer.state.posts[0] as (typeof buffer.state.posts)[0]),
        id: "p_new_channel",
        channelId: "ch_new",
        createdAt: new Date(FIXTURE_NOW.getTime() + 30 * MIN).toISOString(),
      });
      clock = new Date(FIXTURE_NOW.getTime() + HOUR);
      const result = await syncBufferConnection(deps(), accountId);
      expect(names()).toEqual(["Posts", "Channels"]);
      expect(result).toMatchObject({ created: 1 });
      const channels = await db
        .select()
        .from(schema.bufferChannels)
        .where(eq(schema.bufferChannels.userId, userId));
      expect(channels.map((c) => c.bufferChannelId)).toContain("ch_new");
    } finally {
      CHANNELS.pop();
    }
  });
});

describe("metricsReadDue", () => {
  const sentAt = new Date("2026-11-01T10:00:00Z");
  const capture1 = new Date("2026-11-03T10:00:00Z"); // end of day 1

  it("reads when a post has no metrics yet", () => {
    expect(metricsReadDue([{ sentAt, metricsSyncedAt: null }], new Date())).toBe(true);
  });

  it("reads within 75 minutes of a snapshot, once", () => {
    const before = new Date(capture1.getTime() - 60 * MIN);
    const stale = new Date(capture1.getTime() - 20 * HOUR);
    expect(metricsReadDue([{ sentAt, metricsSyncedAt: stale }], before)).toBe(true);
    const fresh = new Date(capture1.getTime() - 70 * MIN);
    expect(metricsReadDue([{ sentAt, metricsSyncedAt: fresh }], before)).toBe(false);
  });

  it("doesn't read between snapshots", () => {
    const midday = new Date(capture1.getTime() - 10 * HOUR);
    expect(metricsReadDue([{ sentAt, metricsSyncedAt: new Date(0) }], midday)).toBe(false);
  });
});

describe("syncDecision", () => {
  it("syncs a never-synced connection, then hourly when idle and every tick when hot", async () => {
    const { userId, accountId } = await createConnection(db);
    expect(await syncDecision(db, accountId, clock)).toEqual({ due: true, reason: "never" });
    await syncBufferConnection(deps(), accountId);

    const at = (m: number) => new Date(FIXTURE_NOW.getTime() + m * MIN);
    expect((await syncDecision(db, accountId, at(15))).reason).toBe("idle");
    expect((await syncDecision(db, accountId, at(59))).reason).toBe("hourly");

    // A post due within 3 hours makes every 15-minute tick count.
    await db
      .update(schema.posts)
      .set({ dueAt: at(120) })
      .where(eq(schema.posts.userId, userId));
    expect(await syncDecision(db, accountId, at(15))).toEqual({ due: true, reason: "hot" });

    await db
      .update(schema.bufferSyncState)
      .set({ status: "error" })
      .where(eq(schema.bufferSyncState.accountId, accountId));
    expect((await syncDecision(db, accountId, at(15))).reason).toBe("retry");
  });

  it("slows down when Buffer's budget is tight, and stops when it's low", async () => {
    const { userId, accountId } = await createConnection(db);
    const at = (m: number) => new Date(FIXTURE_NOW.getTime() + m * MIN);
    // Never synced: the first sync runs whatever the budget.
    expect((await syncDecision(db, accountId, clock, { budget: "low" })).due).toBe(true);
    await syncBufferConnection(deps(), accountId);

    const tight = { budget: "tight" as const };
    expect((await syncDecision(db, accountId, at(59), tight)).due).toBe(false);
    expect((await syncDecision(db, accountId, at(6 * 60), tight)).reason).toBe("hourly");

    // Hot: hourly rather than every 15 minutes.
    await db
      .update(schema.posts)
      .set({ dueAt: at(120) })
      .where(eq(schema.posts.userId, userId));
    expect((await syncDecision(db, accountId, at(15), tight)).due).toBe(false);
    expect(await syncDecision(db, accountId, at(60), tight)).toEqual({ due: true, reason: "hot" });

    // Low: nothing after the first sync, "Sync now" included.
    expect(await syncDecision(db, accountId, at(60), { budget: "low" })).toEqual({
      due: false,
      reason: "budget",
    });
    expect((await syncDecision(db, accountId, at(60), { budget: "low", manual: true })).due).toBe(
      false,
    );
    expect(await syncDecision(db, accountId, at(1), { manual: true })).toEqual({
      due: true,
      reason: "manual",
    });
  });

  it("keeps a typical day well inside Buffer's per-user budget", async () => {
    const { accountId } = await createConnection(db);
    // A day of 15-minute ticks. The fixture has a post due in 24 h, so the
    // last 3 hours of the day are hot.
    let synced = 0;
    for (let tick = 0; tick < 96; tick++) {
      clock = new Date(FIXTURE_NOW.getTime() + tick * 15 * MIN);
      if (!(await syncDecision(db, accountId, clock)).due) continue;
      await syncBufferConnection(deps(), accountId);
      synced++;
    }
    const requests = buffer.state.graphql.length;
    // Idle hourly (~21) + hot every 15 min (~12) + 4 structure reads (×2) + metrics reads.
    expect(synced).toBeLessThanOrEqual(36);
    expect(requests).toBeLessThanOrEqual(50);
    console.info(`simulated day: ${synced} syncs, ${requests} Buffer requests`);
  });
});
