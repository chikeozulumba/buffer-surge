import { type Db, schema } from "@surge/db";
import {
  EXPORT_MAX_ROWS,
  type ForecastVsActual,
  forecastVsActual,
  POST_STATUS_GROUPS,
  type PostStatusGroup,
  statusGroup,
} from "@surge/shared";
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { shownForecast } from "../forecast-select.ts";

const { posts, bufferChannels: channels, forecasts, postMetricsDaily } = schema;

/** One post in an export: what Surge forecast and, once sent, how it did. */
export type ExportRow = {
  postId: string;
  at: Date;
  channel: string;
  service: string;
  status: string;
  statusGroup: PostStatusGroup | "other";
  dueAt: Date | null;
  sentAt: Date | null;
  text: string;
  link: string | null;
  forecast: {
    at: Date;
    method: string;
    modelVersion: string;
    metric: string;
    p10: number;
    p50: number;
    p90: number;
    sensitive: boolean;
    sensitiveReason: string | null;
    topics: string[];
    bestSlot: Date | null;
  } | null;
  result: ForecastVsActual | null;
};

export type ExportFilter = {
  userId: string;
  from: Date;
  until: Date;
  channelId?: string | undefined;
  status?: PostStatusGroup | undefined;
};

const sortAt = sql<Date>`coalesce(${posts.sentAt}, ${posts.dueAt}, ${posts.bufferCreatedAt})`;

/** Rows for an export, oldest first; `truncated` when the range held more than the cap. */
export async function exportRows(
  db: Db,
  f: ExportFilter,
): Promise<{ rows: ExportRow[]; truncated: boolean }> {
  const where: SQL[] = [
    eq(posts.userId, f.userId),
    isNull(posts.deletedAt),
    sql`${sortAt} >= ${f.from.toISOString()}::timestamptz`,
    sql`${sortAt} < ${f.until.toISOString()}::timestamptz`,
  ];
  if (f.channelId) where.push(eq(posts.channelId, f.channelId));
  if (f.status) where.push(inArray(posts.status, [...POST_STATUS_GROUPS[f.status]]));

  const found = await db
    .select({
      id: posts.id,
      at: sortAt,
      status: posts.status,
      service: posts.service,
      text: posts.text,
      dueAt: posts.dueAt,
      sentAt: posts.sentAt,
      link: posts.externalLink,
      channelName: channels.name,
      channelDisplay: channels.displayName,
    })
    .from(posts)
    .innerJoin(channels, eq(channels.id, posts.channelId))
    .where(and(...where))
    .orderBy(asc(sortAt), asc(posts.id))
    .limit(EXPORT_MAX_ROWS + 1);
  const truncated = found.length > EXPORT_MAX_ROWS;
  const list = found.slice(0, EXPORT_MAX_ROWS);
  const ids = list.map((p) => p.id);
  if (!ids.length) return { rows: [], truncated };

  // Every forecast and metric for these posts, in chunks to keep parameter lists sane.
  const history = new Map<string, (typeof forecasts.$inferSelect)[]>();
  const actuals = new Map<
    string,
    { day: number; metric: string; value: number; capturedAt: Date }[]
  >();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const [fRows, mRows] = await Promise.all([
      db
        .select()
        .from(forecasts)
        .where(inArray(forecasts.postId, chunk))
        .orderBy(asc(forecasts.createdAt)),
      db
        .select({
          postId: postMetricsDaily.postId,
          day: postMetricsDaily.day,
          metric: postMetricsDaily.metric,
          value: postMetricsDaily.value,
          capturedAt: postMetricsDaily.capturedAt,
        })
        .from(postMetricsDaily)
        .where(inArray(postMetricsDaily.postId, chunk))
        .orderBy(asc(postMetricsDaily.day), desc(postMetricsDaily.capturedAt)),
    ]);
    // Exports compare the default forecasts; the user's extra ones stay on the post page.
    for (const r of fRows) {
      if (r.requestedBy !== "user") history.set(r.postId, [...(history.get(r.postId) ?? []), r]);
    }
    for (const { postId, ...m } of mRows) actuals.set(postId, [...(actuals.get(postId) ?? []), m]);
  }

  const rows = list.map((p): ExportRow => {
    const group = statusGroup(p.status);
    const sent = group === "sent" && p.sentAt !== null;
    const shown = shownForecast(history.get(p.id) ?? [], sent ? p.sentAt : null);
    const d7 = shown?.days.at(-1);
    const actual = shown
      ? (actuals.get(p.id) ?? [])
          .filter((m) => m.metric === shown.targetMetric)
          .map((m) => ({ day: m.day, value: m.value, capturedAt: m.capturedAt.toISOString() }))
      : [];
    const slot = shown?.bestSlots[0];
    return {
      postId: p.id,
      at: new Date(p.at),
      channel: p.channelDisplay || p.channelName,
      service: p.service,
      status: p.status,
      statusGroup: group,
      dueAt: p.dueAt,
      sentAt: p.sentAt,
      text: p.text,
      link: p.link,
      forecast:
        shown && d7
          ? {
              at: shown.createdAt,
              method: shown.method,
              modelVersion: shown.modelVersion,
              metric: shown.targetMetric,
              p10: d7.p10,
              p50: d7.p50,
              p90: d7.p90,
              sensitive: shown.sensitive,
              sensitiveReason: shown.sensitiveReason,
              topics: shown.topics,
              bestSlot: !sent && slot ? new Date(slot.at) : null,
            }
          : null,
      result: shown && sent ? forecastVsActual(shown.days, actual) : null,
    };
  });
  return { rows, truncated };
}

/** Headline numbers for the PDF's first page. */
export function summarize(rows: readonly ExportRow[]) {
  const withForecast = rows.filter((r) => r.forecast).length;
  const results = rows.flatMap((r) => (r.result ? [r.result] : []));
  const final = results.filter((r) => r.day === 7);
  const errors = results.map((r) => Math.abs(r.error)).sort((a, b) => a - b);
  const median = errors.length ? (errors[Math.floor((errors.length - 1) / 2)] ?? null) : null;
  return {
    posts: rows.length,
    withForecast,
    withResults: results.length,
    complete: final.length,
    insideRange: results.length
      ? results.filter((r) => r.verdict === "within").length / results.length
      : null,
    medianError: median,
    sensitive: rows.filter((r) => r.forecast?.sensitive).length,
  };
}
