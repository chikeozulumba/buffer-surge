import { type Db, schema } from "@surge/db";
import {
  type ChannelSummary,
  forecastMethod,
  POST_STATUS_GROUPS,
  type PostDetail,
  type PostSummary,
  type PostsResponse,
  postsQuery,
  type SyncStatusResponse,
  statusGroup,
} from "@surge/shared";
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { alertSummaries } from "./alerts.ts";

const { posts, bufferChannels: channels } = schema;

/** Feed order: when it went out, else when it's due, else when it was written. */
const sortAt = sql<Date>`coalesce(${posts.sentAt}, ${posts.dueAt}, ${posts.bufferCreatedAt})`;

// Keyset cursor: the last row's sort time and id.
const cursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);
const encodeCursor = (at: Date, id: string) =>
  Buffer.from(JSON.stringify([at.toISOString(), id])).toString("base64url");
function decodeCursor(raw: string) {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString()));
    return parsed.success ? { at: new Date(parsed.data[0]), id: parsed.data[1] } : null;
  } catch {
    return null;
  }
}

type Day7 = { p10: number; p50: number; p90: number; metric: string; method: string };

/** The post's latest default forecast, day 7 only (the list's range bar). The user's own
 * forecasts can have other timelines (a 3-day one has no day 7), so they're left out. */
const latestDay7 = sql<Day7 | null>`(
  select jsonb_build_object(
    'p10', (f.days -> 7 ->> 'p10')::float8,
    'p50', (f.days -> 7 ->> 'p50')::float8,
    'p90', (f.days -> 7 ->> 'p90')::float8,
    'metric', f.target_metric,
    'method', f.method)
  from forecasts f
  where f.post_id = ${posts.id} and f.requested_by = 'system'
  order by f.created_at desc limit 1)`;

const channelColumns = {
  id: channels.id,
  name: channels.name,
  displayName: channels.displayName,
  service: channels.service,
  avatar: channels.avatar,
  isDisconnected: channels.isDisconnected,
};

const summaryColumns = {
  id: posts.id,
  status: posts.status,
  text: posts.text,
  service: posts.service,
  assets: posts.assets,
  dueAt: posts.dueAt,
  sentAt: posts.sentAt,
  createdAt: posts.bufferCreatedAt,
  updatedAt: posts.bufferUpdatedAt,
  sortAt,
  forecast: latestDay7,
  channel: channelColumns,
};

type SummaryRow = {
  id: string;
  status: string;
  text: string;
  service: string;
  assets: schema.PostAsset[];
  dueAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  forecast: Day7 | null;
  channel: ChannelSummary;
};

function toSummary(r: SummaryRow): PostSummary {
  return {
    id: r.id,
    status: r.status,
    statusGroup: statusGroup(r.status),
    text: r.text,
    service: r.service,
    channel: r.channel,
    assetCount: r.assets.length,
    thumbnail: r.assets.find((a) => a.thumbnail)?.thumbnail ?? null,
    media: r.assets.slice(0, 8).map((a) => ({ type: a.type, thumbnail: a.thumbnail ?? null })),
    dueAt: r.dueAt?.toISOString() ?? null,
    sentAt: r.sentAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    forecast: r.forecast
      ? {
          p10: r.forecast.p10,
          p50: r.forecast.p50,
          p90: r.forecast.p90,
          metric: r.forecast.metric,
          ...(forecastMethod.safeParse(r.forecast.method).success
            ? { method: forecastMethod.parse(r.forecast.method) }
            : {}),
        }
      : null,
  };
}

/** Posts, channels and sync status, all scoped to the signed-in user. */
export function postsRoutes(db: Db) {
  const app = new Hono<AppEnv>();

  app.get("/posts", async (c) => {
    const parsed = postsQuery.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "invalid query" }, 400);
    const { status, channelId, cursor, limit, alerts: withAlerts } = parsed.data;
    const userId = c.var.user.id;

    const after = cursor ? decodeCursor(cursor) : null;
    if (cursor && !after) return c.json({ error: "invalid cursor" }, 400);

    // Scheduled posts read soonest first; everything else newest first.
    const ascending = status === "scheduled";
    const base: SQL[] = [eq(posts.userId, userId), isNull(posts.deletedAt)];
    if (channelId) base.push(eq(posts.channelId, channelId));
    if (withAlerts) {
      base.push(
        sql`exists (select 1 from alerts a where a.post_id = ${posts.id} and a.status <> 'ended')`,
      );
    }
    const filters = [...base];
    if (status) filters.push(inArray(posts.status, [...POST_STATUS_GROUPS[status]]));
    if (after) {
      filters.push(
        ascending
          ? sql`(${sortAt}, ${posts.id}) > (${after.at.toISOString()}::timestamptz, ${after.id}::uuid)`
          : sql`(${sortAt}, ${posts.id}) < (${after.at.toISOString()}::timestamptz, ${after.id}::uuid)`,
      );
    }

    const [rows, statusCounts] = await Promise.all([
      db
        .select(summaryColumns)
        .from(posts)
        .innerJoin(channels, eq(channels.id, posts.channelId))
        .where(and(...filters))
        .orderBy(...(ascending ? [asc(sortAt), asc(posts.id)] : [desc(sortAt), desc(posts.id)]))
        .limit(limit + 1),
      db
        .select({ status: posts.status, n: sql<number>`count(*)::int` })
        .from(posts)
        .where(and(...base))
        .groupBy(posts.status),
    ]);

    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const counts: PostsResponse["counts"] = { all: 0, draft: 0, scheduled: 0, sent: 0, error: 0 };
    for (const { status: s, n } of statusCounts) {
      counts.all += n;
      const g = statusGroup(s);
      if (g !== "other") counts[g] += n;
    }

    const alertsByPost = await alertSummaries(
      db,
      page.map((p) => p.id),
    );
    const body: PostsResponse = {
      posts: page.map((p) => ({ ...toSummary(p), alert: alertsByPost.get(p.id) ?? null })),
      nextCursor: rows.length > limit && last ? encodeCursor(new Date(last.sortAt), last.id) : null,
      counts,
    };
    return c.json(body);
  });

  app.get("/posts/:id", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const [row] = await db
      .select({
        ...summaryColumns,
        externalLink: posts.externalLink,
        tags: posts.tags,
        deletedAt: posts.deletedAt,
        isCustomScheduled: posts.isCustomScheduled,
      })
      .from(posts)
      .innerJoin(channels, eq(channels.id, posts.channelId))
      .where(and(eq(posts.id, id.data), eq(posts.userId, c.var.user.id)));
    if (!row) return c.json({ error: "not found" }, 404);

    const changes = await db
      .select({
        kind: schema.postChanges.kind,
        changedFields: schema.postChanges.changedFields,
        detectedAt: schema.postChanges.detectedAt,
      })
      .from(schema.postChanges)
      .where(eq(schema.postChanges.postId, row.id))
      .orderBy(desc(schema.postChanges.detectedAt), desc(schema.postChanges.id))
      .limit(50);

    const alertByPost = await alertSummaries(db, [row.id]);
    const body: PostDetail = {
      ...toSummary(row),
      alert: alertByPost.get(row.id) ?? null,
      externalLink: row.externalLink,
      assets: row.assets,
      tags: row.tags,
      deletedAt: row.deletedAt?.toISOString() ?? null,
      changes: changes.map((ch) => ({ ...ch, detectedAt: ch.detectedAt.toISOString() })),
      timeChosenBy:
        row.isCustomScheduled === null ? null : row.isCustomScheduled ? "user" : "buffer",
    };
    return c.json(body);
  });

  app.get("/channels", async (c) => {
    const rows = await db
      .select(channelColumns)
      .from(channels)
      .where(eq(channels.userId, c.var.user.id))
      .orderBy(asc(channels.service), asc(channels.name));
    return c.json({ channels: rows });
  });

  app.get("/sync-status", async (c) => {
    const [row] = await db
      .select({
        status: schema.bufferSyncState.status,
        lastSucceededAt: schema.bufferSyncState.lastSucceededAt,
        lastError: schema.bufferSyncState.lastError,
      })
      .from(schema.bufferSyncState)
      .where(eq(schema.bufferSyncState.userId, c.var.user.id))
      .orderBy(desc(schema.bufferSyncState.updatedAt))
      .limit(1);
    const body: SyncStatusResponse = {
      status: row?.status ?? "pending",
      lastSucceededAt: row?.lastSucceededAt?.toISOString() ?? null,
      // Only say what went wrong when the user can act on it.
      lastError: row?.status === "error" ? "Couldn't reach Buffer; retrying." : null,
    };
    return c.json(body);
  });

  return app;
}
