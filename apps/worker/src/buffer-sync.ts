import { createHash } from "node:crypto";
import {
  BufferApiError,
  type BufferChannel,
  type BufferPost,
  BufferReauthRequiredError,
  createBufferClient,
  type QueryName,
  type QueryResult,
  type QueryVariables,
  type RateLimitWindow,
} from "@surge/buffer-client";
import { type Db, type Sql, schema } from "@surge/db";
import type { PostAsset, PostTag } from "@surge/db/schema";
import { DEFAULT_RECHECK, type ForecastPayload, statusGroup } from "@surge/shared";
import { and, eq, gt, gte, inArray, isNull, ne, or } from "drizzle-orm";

import type { TokenManager } from "./buffer-tokens.ts";
import {
  METRIC_WINDOW_MS,
  type MetricSnapshotJob,
  metricsReadDue,
  snapshotJobsFor,
} from "./metric-snapshot.ts";

/** Newest-first pages read per organization per sync (50 posts each). */
export const MAX_PAGES_PER_ORG = 20;

/** Organizations and channels are re-read at most this often. */
export const STRUCTURE_TTL_MS = 6 * 60 * 60 * 1000;

/** Pages of sent-post metrics read per organization per sync. */
const MAX_METRICS_PAGES = 4;

/**
 * Older sent posts' results: once a day, up to this many pages (50 posts
 * each) of sent posts per organization, back to METRICS_BACKFILL_MAX_AGE.
 * Their latest totals stand in for day 7 in the ML worker, so a channel
 * gets its own baseline without waiting for new posts to finish a week.
 */
export const METRICS_BACKFILL_PAGES = 4;
export const METRICS_BACKFILL_EVERY_MS = 24 * 60 * 60 * 1000;
export const METRICS_BACKFILL_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;

/** Sent posts older than this are imported but not forecast: their 7-day window is over. */
const FORECAST_SENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type ForecastJob = ForecastPayload & { contentHash: string };
/** A pre-publish re-check: a forecast job delayed to `leadMinutes` before `dueAt`. */
export type RecheckJob = { postId: string; dueAt: Date; leadMinutes: number };

export type SyncDeps = {
  db: Db;
  sql: Sql;
  tokens: TokenManager;
  enqueueForecasts: (jobs: ForecastJob[]) => Promise<void>;
  enqueueMetricSnapshots: (jobs: MetricSnapshotJob[]) => Promise<void>;
  enqueueRechecks: (jobs: RecheckJob[]) => Promise<void>;
  fetch?: typeof fetch;
  /** Every Buffer response's rate-limit windows (see buffer-budget.ts). */
  onRateLimit?: (windows: RateLimitWindow[]) => void;
  now?: () => Date;
  maxPagesPerOrg?: number;
  /**
   * The user's own Buffer API key, if they gave one and it still works.
   * Buffer serves post results only to personal keys, so results are read
   * with it; everything else uses the Sign in with Buffer grant.
   */
  metricsKey?: (userId: string) => Promise<string | null>;
  /** Buffer turned the personal key down: stop using it and tell the user. */
  onMetricsKeyRejected?: (userId: string, message: string) => Promise<void>;
};

export type SyncResult =
  | { status: "skipped"; reason: "missing" | "locked" | "reauth_required" }
  | {
      status: "ok";
      channels: number;
      postsSeen: number;
      created: number;
      updated: number;
      deleted: number;
      forecastsQueued: number;
      metricsUpdated: number;
      snapshotsScheduled: number;
      rechecksScheduled: number;
      /** Organizations and channels were re-read this time. */
      structureRefreshed: boolean;
      /** Older sent posts read for their results, when the daily backfill ran. */
      metricsBackfill: { read: number; withMetrics: number } | null;
    };

// ── Post snapshots and diffs ───────────────────────────────────────────

type Snapshot = {
  status: string;
  text: string;
  channelId: string;
  dueAt: string | null;
  sentAt: string | null;
  externalLink: string | null;
  assets: PostAsset[];
  tags: PostTag[];
};

const TRACKED = [
  "status",
  "text",
  "channelId",
  "dueAt",
  "sentAt",
  "externalLink",
  "assets",
  "tags",
] as const satisfies readonly (keyof Snapshot)[];

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const toDate = (s: string | null | undefined) => (s ? new Date(s) : null);

function snapshotFromBuffer(p: BufferPost, channelId: string): Snapshot {
  return {
    status: p.status,
    text: p.text,
    channelId,
    dueAt: iso(toDate(p.dueAt)),
    sentAt: iso(toDate(p.sentAt)),
    externalLink: p.externalLink ?? null,
    assets: p.assets.map((a) => ({
      type: a.type,
      mimeType: a.mimeType,
      source: a.source,
      thumbnail: a.thumbnail ?? null,
    })),
    tags: p.tags.map((t) => ({ id: t.id, name: t.name })),
  };
}

type StoredPost = typeof schema.posts.$inferSelect;

function snapshotFromRow(r: StoredPost): Snapshot {
  return {
    status: r.status,
    text: r.text,
    channelId: r.channelId,
    dueAt: iso(r.dueAt),
    sentAt: iso(r.sentAt),
    externalLink: r.externalLink,
    assets: r.assets,
    tags: r.tags,
  };
}

/** JSON with sorted object keys: jsonb doesn't keep key order, so plain JSON.stringify can't compare. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function diff(before: Snapshot, after: Snapshot) {
  const fields = TRACKED.filter((k) => canonical(before[k]) !== canonical(after[k]));
  const pick = (s: Snapshot) => Object.fromEntries(fields.map((k) => [k, s[k]]));
  return { fields: [...fields], before: pick(before), after: pick(after) };
}

/** Hash of what a forecast depends on: a change here means a new forecast. */
export function forecastHash(s: Snapshot): string {
  const input = {
    text: s.text,
    channelId: s.channelId,
    dueAt: s.dueAt,
    assets: s.assets.map((a) => [a.type, a.source]),
  };
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function forecastable(s: Snapshot, now: Date): boolean {
  const group = statusGroup(s.status);
  if (group === "draft" || group === "scheduled") return true;
  if (group === "sent" && s.sentAt) {
    return now.getTime() - Date.parse(s.sentAt) < FORECAST_SENT_WINDOW_MS;
  }
  return false;
}

// ── Sync ───────────────────────────────────────────────────────────────

/**
 * Whether the grant covers posts' results. Grants from before insights:read
 * was asked for don't, and every metrics read would fail and spend budget;
 * those users get results after they next sign in.
 */
export function canReadInsights(scope: string | null): boolean {
  return !scope || scope.split(/[\s,]+/).includes("insights:read");
}

/**
 * Read one Buffer connection's channels and posts, upsert them, record
 * changes in `post_changes`, and queue forecasts for new or changed posts.
 * Read-only towards Buffer: it only sends allow-listed queries.
 */
export async function syncBufferConnection(deps: SyncDeps, accountId: string): Promise<SyncResult> {
  const { db, now = () => new Date() } = deps;

  const [conn] = await db
    .select({
      userId: schema.account.userId,
      updatedAt: schema.account.updatedAt,
      scope: schema.account.scope,
    })
    .from(schema.account)
    .where(and(eq(schema.account.id, accountId), eq(schema.account.providerId, "buffer")));
  if (!conn) return { status: "skipped", reason: "missing" };

  const [state] = await db
    .select()
    .from(schema.bufferSyncState)
    .where(eq(schema.bufferSyncState.accountId, accountId));
  // The grant was revoked: wait until the user signs in again (which rewrites the account row).
  if (
    state?.status === "reauth_required" &&
    state.lastErrorAt &&
    conn.updatedAt <= state.lastErrorAt
  ) {
    return { status: "skipped", reason: "reauth_required" };
  }

  // One sync per connection at a time, across every worker process.
  const lock = await deps.sql.reserve();
  try {
    const [row] = await lock<{ locked: boolean }[]>`
      select pg_try_advisory_lock(hashtext(${`buffer-sync:${accountId}`})) as locked`;
    if (!row?.locked) return { status: "skipped", reason: "locked" };
    try {
      await db
        .insert(schema.bufferSyncState)
        .values({ accountId, userId: conn.userId, lastStartedAt: now() })
        .onConflictDoUpdate({
          target: schema.bufferSyncState.accountId,
          set: { lastStartedAt: now() },
        });
      try {
        const result = await runSync(
          deps,
          accountId,
          conn.userId,
          now,
          state?.structureSyncedAt ?? null,
          state?.metricsBackfilledAt ?? null,
          canReadInsights(conn.scope),
        );
        await db
          .update(schema.bufferSyncState)
          .set({
            ...(result.structureRefreshed ? { structureSyncedAt: now() } : {}),
            ...(result.metricsBackfill ? { metricsBackfilledAt: now() } : {}),
            status: "ok",
            lastSucceededAt: now(),
            lastError: null,
            consecutiveFailures: 0,
            postsSeen: result.postsSeen,
          })
          .where(eq(schema.bufferSyncState.accountId, accountId));
        return result;
      } catch (err) {
        const reauth = err instanceof BufferReauthRequiredError;
        await db
          .update(schema.bufferSyncState)
          .set({
            status: reauth ? "reauth_required" : "error",
            lastErrorAt: now(),
            lastError: err instanceof Error ? err.message.slice(0, 500) : String(err),
            consecutiveFailures: (state?.consecutiveFailures ?? 0) + 1,
          })
          .where(eq(schema.bufferSyncState.accountId, accountId));
        throw err;
      }
    } finally {
      await lock`select pg_advisory_unlock(hashtext(${`buffer-sync:${accountId}`}))`;
    }
  } finally {
    lock.release();
  }
}

async function runSync(
  deps: SyncDeps,
  accountId: string,
  userId: string,
  now: () => Date,
  structureSyncedAt: Date | null,
  metricsBackfilledAt: Date | null = null,
  insights = true,
): Promise<Extract<SyncResult, { status: "ok" }>> {
  const { db, tokens } = deps;
  const maxPages = deps.maxPagesPerOrg ?? MAX_PAGES_PER_ORG;

  // Every Buffer call goes through here: one retry with a refreshed token on 401.
  async function buffer<N extends QueryName>(
    name: N,
    variables: QueryVariables<N>,
  ): Promise<QueryResult<N>> {
    const client = (accessToken: string) =>
      createBufferClient({
        accessToken,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
        ...(deps.onRateLimit ? { onRateLimit: deps.onRateLimit } : {}),
      });
    const token = await tokens.getAccessToken(accountId);
    try {
      return await client(token).query(name, variables);
    } catch (err) {
      if (!(err instanceof BufferApiError && err.isUnauthorized)) throw err;
      return client(await tokens.forceRefresh(accountId, token)).query(name, variables);
    }
  }

  // Post results: with the user's personal key when there is one.
  const metricsKey = deps.metricsKey ? await deps.metricsKey(userId) : null;
  if (metricsKey) insights = true;
  async function readMetrics(
    organizationId: string,
    after: string | null | undefined,
  ): Promise<QueryResult<"sentPostMetrics">> {
    if (!metricsKey) return buffer("sentPostMetrics", { organizationId, after });
    try {
      // Its own rate limits, so it doesn't feed the app client's budget.
      return await createBufferClient({
        accessToken: metricsKey,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      }).query("sentPostMetrics", { organizationId, after });
    } catch (err) {
      const rejected =
        err instanceof BufferApiError &&
        !err.isRateLimited &&
        (err.isUnauthorized || err.status === 403 || err.code === "FORBIDDEN");
      if (rejected) {
        await deps.onMetricsKeyRejected?.(
          userId,
          "Buffer stopped accepting your API key. Add a new one to keep seeing post results.",
        );
      }
      // Best-effort, like any results read: never fails the post sync.
      throw new Error(`personal API key: ${String(err)}`);
    }
  }

  const backfillDue =
    insights &&
    (!metricsBackfilledAt ||
      now().getTime() - metricsBackfilledAt.getTime() >= METRICS_BACKFILL_EVERY_MS);
  const backfill = { read: 0, withMetrics: 0 };
  const totals = {
    channels: 0,
    postsSeen: 0,
    created: 0,
    updated: 0,
    deleted: 0,
    metricsUpdated: 0,
  };

  /**
   * Refresh the latest metrics of posts sent in the snapshot window, with one
   * extra read only when the organization has such posts. Best-effort: a
   * failure here is logged and doesn't fail the post sync (except token and
   * rate-limit errors, which would fail every other read too).
   */
  async function syncSentMetrics(organizationId: string): Promise<number> {
    const syncedAt = now();
    const cutoff = new Date(syncedAt.getTime() - METRIC_WINDOW_MS);
    const p = schema.posts;
    const recent = await db
      .select({ sentAt: p.sentAt, metricsSyncedAt: p.metricsSyncedAt })
      .from(p)
      .where(
        and(
          eq(p.userId, userId),
          eq(p.organizationId, organizationId),
          eq(p.status, "sent"),
          isNull(p.deletedAt),
          gte(p.sentAt, cutoff),
        ),
      );
    // Spend the read only when a snapshot is coming up (or a post has none yet).
    if (!metricsReadDue(recent, syncedAt)) return 0;

    let updated = 0;
    let after: string | null | undefined;
    try {
      for (let page = 0; page < MAX_METRICS_PAGES; page++) {
        const { posts } = await readMetrics(organizationId, after);
        let pastWindow = false;
        for (const { node } of posts.edges) {
          if (node.sentAt && Date.parse(node.sentAt) < cutoff.getTime()) {
            pastWindow = true;
            continue;
          }
          if (!node.metrics) continue;
          const saved = await db
            .update(p)
            .set({
              metrics: node.metrics.map(({ name, type, unit, value }) => ({
                name,
                type,
                unit,
                value,
              })),
              metricsUpdatedAt: toDate(node.metricsUpdatedAt),
              metricsSyncedAt: syncedAt,
            })
            .where(and(eq(p.userId, userId), eq(p.bufferPostId, node.id)))
            .returning({ id: p.id });
          updated += saved.length;
        }
        after = posts.pageInfo.endCursor;
        if (pastWindow || !posts.pageInfo.hasNextPage || !after) break;
      }
    } catch (err) {
      if (err instanceof BufferReauthRequiredError) throw err;
      if (err instanceof BufferApiError && (err.isRateLimited || err.isUnauthorized)) throw err;
      console.warn(`buffer-sync: post metrics for org ${organizationId} failed: ${String(err)}`);
    }
    return updated;
  }

  /**
   * Results of older sent posts (past the snapshot window), read newest
   * first. Best-effort, like syncSentMetrics.
   */
  async function backfillMetrics(
    organizationId: string,
  ): Promise<{ read: number; withMetrics: number }> {
    const syncedAt = now();
    const oldest = syncedAt.getTime() - METRICS_BACKFILL_MAX_AGE_MS;
    const p = schema.posts;
    let read = 0;
    let withMetrics = 0;
    let after: string | null | undefined;
    try {
      for (let page = 0; page < METRICS_BACKFILL_PAGES; page++) {
        const { posts } = await readMetrics(organizationId, after);
        let tooOld = false;
        for (const { node } of posts.edges) {
          if (node.sentAt && Date.parse(node.sentAt) < oldest) {
            tooOld = true;
            continue;
          }
          read++;
          if (!node.metrics?.length) continue;
          withMetrics++;
          await db
            .update(p)
            .set({
              metrics: node.metrics.map(({ name, type, unit, value }) => ({
                name,
                type,
                unit,
                value,
              })),
              metricsUpdatedAt: toDate(node.metricsUpdatedAt),
              metricsSyncedAt: syncedAt,
            })
            .where(and(eq(p.userId, userId), eq(p.bufferPostId, node.id)));
        }
        after = posts.pageInfo.endCursor;
        if (tooOld || !posts.pageInfo.hasNextPage || !after) break;
      }
    } catch (err) {
      if (err instanceof BufferReauthRequiredError) throw err;
      if (err instanceof BufferApiError && (err.isRateLimited || err.isUnauthorized)) throw err;
      console.warn(
        `buffer-sync: metrics backfill for org ${organizationId} failed: ${String(err)}`,
      );
    }
    return { read, withMetrics };
  }
  const forecasts: ForecastJob[] = [];

  // Organizations and channels change rarely: re-read them every 6 hours,
  // or at once when a post names a channel Surge hasn't seen.
  const structureFresh =
    !!structureSyncedAt && now().getTime() - structureSyncedAt.getTime() < STRUCTURE_TTL_MS;
  let structureRefreshed = false;
  let orgIds: string[];
  if (structureFresh) {
    const rows = await db
      .selectDistinct({ id: schema.bufferChannels.organizationId })
      .from(schema.bufferChannels)
      .where(eq(schema.bufferChannels.userId, userId));
    orgIds = rows.map((r) => r.id);
  } else {
    const { account } = await buffer("organizations", {});
    orgIds = account.organizations.map((o) => o.id);
    structureRefreshed = true;
  }

  for (const orgId of orgIds) {
    const org = { id: orgId };
    let channels: BufferChannel[] | null = structureRefreshed
      ? (await buffer("channels", { organizationId: org.id })).channels
      : null;

    // Read every page before writing, so a failed read leaves the database untouched.
    const seen: BufferPost[] = [];
    let after: string | null | undefined;
    let complete = false;
    for (let page = 0; page < maxPages; page++) {
      const { posts } = await buffer("posts", { organizationId: org.id, after });
      seen.push(...posts.edges.map((e) => e.node));
      after = posts.pageInfo.endCursor;
      if (!posts.pageInfo.hasNextPage || !after) {
        complete = true;
        break;
      }
    }

    const stored = await db
      .select({ id: schema.bufferChannels.id, bufferId: schema.bufferChannels.bufferChannelId })
      .from(schema.bufferChannels)
      .where(
        and(
          eq(schema.bufferChannels.userId, userId),
          eq(schema.bufferChannels.organizationId, org.id),
        ),
      );
    if (!channels) {
      const known = new Set(stored.map((c) => c.bufferId));
      if (seen.some((p) => !known.has(p.channelId))) {
        channels = (await buffer("channels", { organizationId: org.id })).channels;
      }
    }
    const readChannels = channels;

    await db.transaction(async (tx) => {
      const channelIds = new Map<string, string>(
        readChannels ? [] : stored.map((c) => [c.bufferId, c.id]),
      );
      for (const ch of readChannels ?? []) {
        const values = {
          organizationId: ch.organizationId,
          name: ch.name,
          displayName: ch.displayName ?? null,
          service: ch.service,
          avatar: ch.avatar ?? null,
          timezone: ch.timezone ?? null,
          isDisconnected: ch.isDisconnected,
        };
        const [saved] = await tx
          .insert(schema.bufferChannels)
          .values({ userId, bufferChannelId: ch.id, ...values })
          .onConflictDoUpdate({
            target: [schema.bufferChannels.userId, schema.bufferChannels.bufferChannelId],
            set: values,
          })
          .returning({ id: schema.bufferChannels.id });
        if (saved) channelIds.set(ch.id, saved.id);
      }
      totals.channels += channelIds.size;

      const existing = new Map(
        (
          await tx
            .select()
            .from(schema.posts)
            .where(and(eq(schema.posts.userId, userId), eq(schema.posts.organizationId, org.id)))
        ).map((r) => [r.bufferPostId, r]),
      );

      const syncedAt = now();
      const seenIds = new Set<string>();
      const unchanged: string[] = [];

      for (const p of seen) {
        const channelId = channelIds.get(p.channelId);
        if (!channelId || seenIds.has(p.id)) continue; // channel outside this org, or a repeat across pages
        seenIds.add(p.id);
        totals.postsSeen++;

        const snap = snapshotFromBuffer(p, channelId);
        const hash = forecastHash(snap);
        const columns = {
          channelId,
          status: snap.status,
          service: p.channelService,
          text: snap.text,
          assets: snap.assets,
          tags: snap.tags,
          externalLink: snap.externalLink,
          dueAt: toDate(snap.dueAt),
          sentAt: toDate(snap.sentAt),
          bufferCreatedAt: new Date(p.createdAt),
          bufferUpdatedAt: new Date(p.updatedAt),
          contentHash: hash,
          lastSyncedAt: syncedAt,
          isCustomScheduled: p.isCustomScheduled ?? null,
          shareMode: p.shareMode ?? null,
        };

        const prev = existing.get(p.id);
        if (!prev) {
          const [saved] = await tx
            .insert(schema.posts)
            .values({ userId, bufferPostId: p.id, organizationId: org.id, ...columns })
            .returning({ id: schema.posts.id });
          if (!saved) continue;
          await tx.insert(schema.postChanges).values({
            postId: saved.id,
            userId,
            kind: "created",
            changedFields: [],
            after: snap,
          });
          totals.created++;
          if (forecastable(snap, syncedAt)) {
            forecasts.push({ postId: saved.id, reason: "new", contentHash: hash });
          }
          continue;
        }

        // Queue until a forecast for this exact content is in the queue (a
        // failed enqueue last time is retried here).
        if (prev.forecastQueuedHash !== hash && forecastable(snap, syncedAt)) {
          forecasts.push({
            postId: prev.id,
            reason: prev.forecastQueuedHash ? "changed" : "new",
            contentHash: hash,
          });
        }

        const change = diff(snapshotFromRow(prev), snap);
        const restored = prev.deletedAt !== null;
        if (!change.fields.length && !restored) {
          // Who picked the time isn't a post change, but keep it current.
          if (
            prev.isCustomScheduled !== columns.isCustomScheduled ||
            prev.shareMode !== columns.shareMode
          ) {
            await tx
              .update(schema.posts)
              .set({ isCustomScheduled: columns.isCustomScheduled, shareMode: columns.shareMode })
              .where(eq(schema.posts.id, prev.id));
          }
          unchanged.push(prev.id);
          continue;
        }
        await tx
          .update(schema.posts)
          .set({ ...columns, deletedAt: null })
          .where(eq(schema.posts.id, prev.id));
        await tx.insert(schema.postChanges).values({
          postId: prev.id,
          userId,
          kind: "updated",
          changedFields: restored ? [...change.fields, "deletedAt"] : change.fields,
          before: restored ? { ...change.before, deletedAt: iso(prev.deletedAt) } : change.before,
          after: restored ? { ...change.after, deletedAt: null } : change.after,
        });
        totals.updated++;
      }

      if (unchanged.length) {
        await tx
          .update(schema.posts)
          .set({ lastSyncedAt: syncedAt })
          .where(inArray(schema.posts.id, unchanged));
      }

      // Posts Buffer no longer returns were deleted there. If the read stopped
      // at the page cap, only posts inside the window it covered count.
      const oldestSeen = seen.reduce<number>(
        (min, p) => Math.min(min, Date.parse(p.createdAt)),
        Number.POSITIVE_INFINITY,
      );
      const gone = [...existing.values()].filter(
        (r) =>
          !seenIds.has(r.bufferPostId) &&
          r.deletedAt === null &&
          (complete || r.bufferCreatedAt.getTime() >= oldestSeen),
      );
      if (gone.length) {
        await tx
          .update(schema.posts)
          .set({ deletedAt: syncedAt })
          .where(
            and(
              inArray(
                schema.posts.id,
                gone.map((r) => r.id),
              ),
              isNull(schema.posts.deletedAt),
            ),
          );
        await tx.insert(schema.postChanges).values(
          gone.map((r) => ({
            postId: r.id,
            userId,
            kind: "deleted" as const,
            changedFields: ["deletedAt"],
            before: { deletedAt: null },
            after: { deletedAt: syncedAt.toISOString() },
          })),
        );
        totals.deleted += gone.length;
      }
    });

    if (insights) totals.metricsUpdated += await syncSentMetrics(org.id);
    if (backfillDue) {
      const b = await backfillMetrics(org.id);
      backfill.read += b.read;
      backfill.withMetrics += b.withMetrics;
    }
  }

  // After commit, so the ML worker never sees a post id that isn't there yet.
  // Only then mark them queued: if enqueueing fails, the next sync retries.
  if (forecasts.length) {
    await deps.enqueueForecasts(forecasts);
    for (const f of forecasts) {
      await db
        .update(schema.posts)
        .set({ forecastQueuedHash: f.contentHash })
        .where(eq(schema.posts.id, f.postId));
    }
  }

  // Snapshot jobs for posts newly sent (or re-sent) inside the 8-day window.
  const p = schema.posts;
  const sent = await db
    .select({ id: p.id, sentAt: p.sentAt })
    .from(p)
    .where(
      and(
        eq(p.userId, userId),
        eq(p.status, "sent"),
        isNull(p.deletedAt),
        gte(p.sentAt, new Date(now().getTime() - METRIC_WINDOW_MS)),
        or(isNull(p.snapshotsScheduledFor), ne(p.snapshotsScheduledFor, p.sentAt)),
      ),
    );
  let snapshotsScheduled = 0;
  for (const post of sent) {
    if (!post.sentAt) continue;
    const jobs = snapshotJobsFor(post.id, post.sentAt, now());
    if (jobs.length) await deps.enqueueMetricSnapshots(jobs);
    await db.update(p).set({ snapshotsScheduledFor: post.sentAt }).where(eq(p.id, post.id));
    snapshotsScheduled += jobs.length;
  }

  // A pre-publish re-check per scheduled due time, at the user's lead and only
  // if they have it on, while there's still time to run it. A reschedule (or a
  // new lead, which clears recheck_scheduled_for) queues a new one; the old
  // one finds itself stale.
  const [prefs] = await db
    .select({
      enabled: schema.userPreferences.recheckEnabled,
      lead: schema.userPreferences.recheckLeadMinutes,
    })
    .from(schema.userPreferences)
    .where(eq(schema.userPreferences.userId, userId));
  const recheckOn = prefs?.enabled ?? DEFAULT_RECHECK.enabled;
  const leadMinutes = prefs?.lead ?? DEFAULT_RECHECK.leadMinutes;
  const upcoming = !recheckOn
    ? []
    : await db
        .select({ id: p.id, dueAt: p.dueAt })
        .from(p)
        .where(
          and(
            eq(p.userId, userId),
            eq(p.status, "scheduled"),
            isNull(p.deletedAt),
            gt(p.dueAt, new Date(now().getTime() + leadMinutes * 60_000)),
            or(isNull(p.recheckScheduledFor), ne(p.recheckScheduledFor, p.dueAt)),
          ),
        );
  const rechecks = upcoming.flatMap((r) =>
    r.dueAt ? [{ postId: r.id, dueAt: r.dueAt, leadMinutes }] : [],
  );
  if (rechecks.length) {
    await deps.enqueueRechecks(rechecks);
    for (const r of rechecks) {
      await db.update(p).set({ recheckScheduledFor: r.dueAt }).where(eq(p.id, r.postId));
    }
  }

  return {
    status: "ok",
    ...totals,
    forecastsQueued: forecasts.length,
    snapshotsScheduled,
    rechecksScheduled: rechecks.length,
    structureRefreshed,
    metricsBackfill: backfillDue ? backfill : null,
  };
}
