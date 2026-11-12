import { BufferReauthRequiredError } from "@surge/buffer-client";
import { schema } from "@surge/db";
import { asc, eq } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type ForecastJob, type RecheckJob, syncBufferConnection } from "./buffer-sync.ts";
import { createTokenManager } from "./buffer-tokens.ts";
import { createFakeBuffer, type FakeBuffer, FIXTURE_NOW } from "./fixtures/buffer.ts";
import type { MetricSnapshotJob } from "./metric-snapshot.ts";
import { cleanup, createConnection, createTestDb, TEST_CLIENT, TEST_SECRET } from "./test-utils.ts";

const server = setupServer();
const { db, sql } = createTestDb();
let buffer: FakeBuffer;
let queued: ForecastJob[];
let snapshots: MetricSnapshotJob[];
let rechecks: RecheckJob[];

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  buffer = createFakeBuffer();
  server.resetHandlers(...buffer.handlers);
  queued = [];
  snapshots = [];
  rechecks = [];
});
afterAll(async () => {
  server.close();
  await cleanup(db);
  await sql.end();
});

function deps(overrides: { enqueueForecasts?: (jobs: ForecastJob[]) => Promise<void> } = {}) {
  return {
    db,
    sql,
    tokens: createTokenManager({ db, secret: TEST_SECRET, ...TEST_CLIENT }),
    enqueueForecasts: async (jobs: ForecastJob[]) => {
      queued.push(...jobs);
    },
    enqueueMetricSnapshots: async (jobs: MetricSnapshotJob[]) => {
      snapshots.push(...jobs);
    },
    enqueueRechecks: async (jobs: RecheckJob[]) => {
      rechecks.push(...jobs);
    },
    now: () => FIXTURE_NOW,
    ...overrides,
  };
}

const postsOf = (userId: string) =>
  db.select().from(schema.posts).where(eq(schema.posts.userId, userId));
const changesOf = (userId: string) =>
  db
    .select()
    .from(schema.postChanges)
    .where(eq(schema.postChanges.userId, userId))
    .orderBy(asc(schema.postChanges.id));

describe("buffer-sync", () => {
  it("imports drafts, scheduled and sent posts with their channels", async () => {
    const { userId, accountId } = await createConnection(db);
    const result = await syncBufferConnection(deps(), accountId);

    expect(result).toMatchObject({ status: "ok", channels: 2, postsSeen: 4, created: 4 });
    const posts = await postsOf(userId);
    expect(posts.map((p) => [p.bufferPostId, p.status]).sort()).toEqual([
      ["p_draft", "draft"],
      ["p_old", "sent"],
      ["p_sched", "scheduled"],
      ["p_sent", "sent"],
    ]);
    const sched = posts.find((p) => p.bufferPostId === "p_sched");
    expect(sched).toMatchObject({
      service: "instagram",
      organizationId: "org_1",
      tags: [{ id: "t1", name: "launch" }],
      assets: [expect.objectContaining({ mimeType: "image/jpeg" })],
    });
    expect(sched?.dueAt?.toISOString()).toBe("2026-11-04T12:00:00.000Z");

    const channels = await db
      .select()
      .from(schema.bufferChannels)
      .where(eq(schema.bufferChannels.userId, userId));
    expect(channels.map((c) => c.service).sort()).toEqual(["instagram", "linkedin"]);

    const changes = await changesOf(userId);
    expect(changes).toHaveLength(4);
    expect(changes.every((c) => c.kind === "created")).toBe(true);

    // Forecasts for the draft, the scheduled post and the post sent yesterday;
    // not for the one sent 40 days ago.
    const byId = new Map(posts.map((p) => [p.id, p.bufferPostId]));
    expect(queued.map((j) => [byId.get(j.postId), j.reason]).sort()).toEqual([
      ["p_draft", "new"],
      ["p_sched", "new"],
      ["p_sent", "new"],
    ]);

    const [state] = await db
      .select()
      .from(schema.bufferSyncState)
      .where(eq(schema.bufferSyncState.accountId, accountId));
    expect(state).toMatchObject({ status: "ok", postsSeen: 4, consecutiveFailures: 0 });

    // Read-only: only allow-listed queries went to Buffer.
    expect(buffer.state.graphql.map((g) => g.query.split(/[\s({]/, 2)[1])).toEqual([
      "Organizations",
      "Channels",
      "Posts",
      "SentPostMetrics",
    ]);
    expect(JSON.stringify(buffer.state.graphql)).not.toMatch(/mutation/i);
  });

  it("skips results reads for grants from before insights:read", async () => {
    const { accountId } = await createConnection(db, {
      scope: "account:read,posts:read,offline_access",
      metricsBackfilledAt: null,
    });
    const result = await syncBufferConnection(deps(), accountId);
    expect(result).toMatchObject({ status: "ok", metricsBackfill: null });
    expect(buffer.state.graphql.map((g) => g.query.split(/[\s({]/, 2)[1])).toEqual([
      "Organizations",
      "Channels",
      "Posts",
    ]);
  });

  it("reads results with the user's own API key when the grant can't", async () => {
    const { accountId } = await createConnection(db, {
      scope: "account:read,posts:read,offline_access",
      metricsBackfilledAt: null,
    });
    buffer.state.accessTokens.add("personal-key");
    const rejected: string[] = [];
    const result = await syncBufferConnection(
      {
        ...deps(),
        metricsKey: async () => "personal-key",
        onMetricsKeyRejected: async (_u, m) => void rejected.push(m),
      },
      accountId,
    );
    expect(result).toMatchObject({ status: "ok" });
    const calls = buffer.state.graphql.map((g, i) => [
      g.query.split(/[\s({]/, 2)[1],
      buffer.state.tokensUsed[i] === "personal-key" ? "key" : "grant",
    ]);
    // Posts with the grant; results (snapshot window and backfill) with the key.
    expect(calls.filter(([, t]) => t === "key").map(([q]) => q)).toEqual(
      expect.arrayContaining(["SentPostMetrics"]),
    );
    expect(calls.filter(([q]) => q !== "SentPostMetrics").every(([, t]) => t === "grant")).toBe(
      true,
    );
    expect(rejected).toEqual([]);
  });

  it("stops using a personal key Buffer turns down, without failing the sync", async () => {
    const { accountId } = await createConnection(db, {
      scope: "account:read,posts:read,offline_access",
      metricsBackfilledAt: null,
    });
    const rejected: string[] = [];
    const result = await syncBufferConnection(
      {
        ...deps(),
        metricsKey: async () => "revoked-key",
        onMetricsKeyRejected: async (_u, m) => void rejected.push(m),
      },
      accountId,
    );
    expect(result).toMatchObject({ status: "ok" });
    expect(rejected[0]).toMatch(/stopped accepting your API key/);
  });

  it("records changes, deletions and re-forecasts only when the content changes", async () => {
    const { userId, accountId } = await createConnection(db);
    await syncBufferConnection(deps(), accountId);
    queued = [];

    const posts = buffer.state.posts;
    const sched = posts.find((p) => p.id === "p_sched");
    const draft = posts.find((p) => p.id === "p_draft");
    if (!sched || !draft) throw new Error("fixture");
    sched.text = "Launch day! New collection drops at 1pm";
    sched.dueAt = "2026-11-04T13:00:00.000Z";
    draft.tags = [{ id: "t2", name: "autumn" }]; // not forecast-relevant
    buffer.state.posts = posts.filter((p) => p.id !== "p_sent"); // deleted in Buffer

    const result = await syncBufferConnection(deps(), accountId);
    expect(result).toMatchObject({ status: "ok", created: 0, updated: 2, deleted: 1 });

    const changes = (await changesOf(userId)).slice(4);
    const stored = new Map((await postsOf(userId)).map((p) => [p.id, p]));
    const summary = changes.map((c) => [
      stored.get(c.postId)?.bufferPostId,
      c.kind,
      [...c.changedFields].sort(),
    ]);
    expect(summary).toEqual(
      expect.arrayContaining([
        ["p_sched", "updated", ["dueAt", "text"]],
        ["p_draft", "updated", ["tags"]],
        ["p_sent", "deleted", ["deletedAt"]],
      ]),
    );
    expect(summary).toHaveLength(3);
    const schedChange = changes.find((c) => stored.get(c.postId)?.bufferPostId === "p_sched");
    expect(schedChange?.before).toMatchObject({ text: "Launch day! New collection drops at noon" });
    expect(schedChange?.after).toMatchObject({ dueAt: "2026-11-04T13:00:00.000Z" });

    expect(queued.map((j) => [stored.get(j.postId)?.bufferPostId, j.reason])).toEqual([
      ["p_sched", "changed"],
    ]);
    expect([...stored.values()].find((p) => p.bufferPostId === "p_sent")?.deletedAt).toEqual(
      FIXTURE_NOW,
    );

    // A third read with nothing new records nothing.
    queued = [];
    const again = await syncBufferConnection(deps(), accountId);
    expect(again).toMatchObject({ created: 0, updated: 0, deleted: 0, forecastsQueued: 0 });
    expect(await changesOf(userId)).toHaveLength(7);
  });

  it("keeps who picked each post's time (Buffer's queue or the user) without logging a change", async () => {
    const { userId, accountId } = await createConnection(db);
    await syncBufferConnection(deps(), accountId);
    const sched = (await postsOf(userId)).find((p) => p.bufferPostId === "p_sched");
    expect([sched?.isCustomScheduled, sched?.shareMode]).toEqual([false, "addToQueue"]);
    const before = (await changesOf(userId)).length;
    const post = buffer.state.posts.find((p) => p.id === "p_sched");
    if (!post) throw new Error("fixture");
    post.isCustomScheduled = true;
    post.shareMode = "customScheduled";
    await syncBufferConnection(deps(), accountId);
    const after = (await postsOf(userId)).find((p) => p.bufferPostId === "p_sched");
    expect([after?.isCustomScheduled, after?.shareMode]).toEqual([true, "customScheduled"]);
    expect(await changesOf(userId)).toHaveLength(before);
  });

  it("queues one pre-publish re-check per scheduled due time", async () => {
    const { userId, accountId } = await createConnection(db);
    const first = await syncBufferConnection(deps(), accountId);
    expect(first).toMatchObject({ rechecksScheduled: 1 });
    const stored = new Map((await postsOf(userId)).map((p) => [p.bufferPostId, p]));
    const sched = stored.get("p_sched");
    expect(rechecks).toEqual([{ postId: sched?.id, dueAt: sched?.dueAt, leadMinutes: 30 }]);
    expect(sched?.recheckScheduledFor).toEqual(sched?.dueAt);

    // Same due time: nothing new.
    rechecks = [];
    await syncBufferConnection(deps(), accountId);
    expect(rechecks).toEqual([]);

    // Rescheduled: a re-check for the new time.
    const post = buffer.state.posts.find((p) => p.id === "p_sched");
    if (!post) throw new Error("fixture");
    post.dueAt = new Date(FIXTURE_NOW.getTime() + 48 * 3_600_000).toISOString();
    await syncBufferConnection(deps(), accountId);
    expect(rechecks.map((r) => r.dueAt.toISOString())).toEqual([post.dueAt]);

    // Moved to 20 minutes from now: too late for a re-check (the change forecast covers it).
    rechecks = [];
    post.dueAt = new Date(FIXTURE_NOW.getTime() + 20 * 60_000).toISOString();
    await syncBufferConnection(deps(), accountId);
    expect(rechecks).toEqual([]);
  });

  it("uses the user's pre-publish settings: their lead, or none when it's off", async () => {
    const { userId, accountId } = await createConnection(db);
    await db
      .insert(schema.userPreferences)
      .values({ userId, targetCountries: ["GB"], recheckLeadMinutes: 120 });
    await syncBufferConnection(deps(), accountId);
    expect(rechecks.map((r) => r.leadMinutes)).toEqual([120]);

    rechecks = [];
    await db
      .update(schema.userPreferences)
      .set({ recheckEnabled: false })
      .where(eq(schema.userPreferences.userId, userId));
    await db
      .update(schema.posts)
      .set({ recheckScheduledFor: null })
      .where(eq(schema.posts.userId, userId));
    await syncBufferConnection(deps(), accountId);
    expect(rechecks).toEqual([]);
  });

  it("follows pagination and only treats posts inside the read window as deleted", async () => {
    const { userId, accountId } = await createConnection(db);
    buffer.state.pageSize = 1;

    const capped = await syncBufferConnection({ ...deps(), maxPagesPerOrg: 2 }, accountId);
    expect(capped).toMatchObject({ postsSeen: 2, created: 2, deleted: 0 });

    const full = await syncBufferConnection(deps(), accountId);
    expect(full).toMatchObject({ postsSeen: 4, created: 2, deleted: 0 });
    expect(buffer.state.graphql.filter((g) => g.query.startsWith("query Posts"))).toHaveLength(6);

    // With the cap, posts older than the window it read are left alone.
    const again = await syncBufferConnection({ ...deps(), maxPagesPerOrg: 1 }, accountId);
    expect(again).toMatchObject({ postsSeen: 1, deleted: 0 });
    expect((await postsOf(userId)).filter((p) => p.deletedAt)).toHaveLength(0);
  });

  it("refreshes the token once when Buffer rejects it, then carries on", async () => {
    const { accountId } = await createConnection(db);
    buffer.state.accessTokens.clear(); // at-0 was revoked by Buffer before its expiry
    const result = await syncBufferConnection(deps(), accountId);
    expect(result).toMatchObject({ status: "ok", created: 4 });
    expect(buffer.state.tokenRequests).toHaveLength(1);
  });

  it("marks the connection reauth_required when the grant is revoked, and stops calling Buffer", async () => {
    const { accountId } = await createConnection(db, { expiresAt: new Date(0) });
    buffer.state.refreshTokens.clear();

    // Real clock: the account row's updatedAt (set by sign-in) is compared with the failure time.
    const realClock = { ...deps(), now: () => new Date() };
    await expect(syncBufferConnection(realClock, accountId)).rejects.toThrow(
      BufferReauthRequiredError,
    );
    const [state] = await db
      .select()
      .from(schema.bufferSyncState)
      .where(eq(schema.bufferSyncState.accountId, accountId));
    expect(state).toMatchObject({ status: "reauth_required", consecutiveFailures: 1 });

    const calls = buffer.state.tokenRequests.length;
    expect(await syncBufferConnection(realClock, accountId)).toEqual({
      status: "skipped",
      reason: "reauth_required",
    });
    expect(buffer.state.tokenRequests).toHaveLength(calls);
  });

  it("retries forecasts that failed to queue on the next sync", async () => {
    const { accountId } = await createConnection(db);
    await expect(
      syncBufferConnection(
        deps({
          enqueueForecasts: async () => {
            throw new Error("redis down");
          },
        }),
        accountId,
      ),
    ).rejects.toThrow("redis down");

    const result = await syncBufferConnection(deps(), accountId);
    expect(result).toMatchObject({ created: 0, forecastsQueued: 3 });
    expect(queued.map((j) => j.reason)).toEqual(["new", "new", "new"]);
  });

  it("runs one sync per connection at a time", async () => {
    const { accountId } = await createConnection(db);
    const results = await Promise.all([
      syncBufferConnection(deps(), accountId),
      syncBufferConnection(deps(), accountId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["ok", "skipped"]);
  });
});
