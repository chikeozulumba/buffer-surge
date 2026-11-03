import { type Db, schema } from "@surge/db";
import type { MetricSnapshotPayload } from "@surge/shared";
import { eq, sql } from "drizzle-orm";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Snapshot days 0–7 after a post is sent. */
export const METRIC_DAYS = 8;

/** Sent posts are followed for this long (the end of day 7). */
export const METRIC_WINDOW_MS = METRIC_DAYS * DAY_MS;

/** A capture time this recently passed is still taken (a sync ran a little late). */
const LATE_GRACE_MS = 60 * 60 * 1000;

/** Day `d`'s snapshot is taken at the end of that day: sent_at + (d + 1) × 24 h. */
export const captureTime = (sentAt: Date, day: number) =>
  new Date(sentAt.getTime() + (day + 1) * DAY_MS);

/** Metrics are read this long before a snapshot (more than an hourly sync's gap). */
export const METRICS_LEAD_MS = 75 * 60 * 1000;

/**
 * Whether a sync should spend a Buffer read on sent-post metrics: some post
 * in the window has none yet, or one of its snapshots falls within the next
 * 75 minutes and its metrics were read before that lead window opened.
 */
export function metricsReadDue(
  posts: { sentAt: Date | null; metricsSyncedAt: Date | null }[],
  now: Date,
): boolean {
  return posts.some(({ sentAt, metricsSyncedAt }) => {
    if (!sentAt) return false;
    if (!metricsSyncedAt) return true;
    for (let day = 0; day < METRIC_DAYS; day++) {
      const at = captureTime(sentAt, day).getTime();
      if (at > now.getTime() && at - now.getTime() <= METRICS_LEAD_MS) {
        return metricsSyncedAt.getTime() < at - METRICS_LEAD_MS;
      }
    }
    return false;
  });
}

export type MetricSnapshotJob = MetricSnapshotPayload & { runAt: Date; jobId: string };

/**
 * The snapshot jobs still to run for a post sent at `sentAt`. Days whose end
 * passed more than an hour ago are skipped: a snapshot taken late would
 * record later numbers under an earlier day. The job id includes sent_at,
 * so a post that's re-sent gets a fresh set.
 */
export function snapshotJobsFor(postId: string, sentAt: Date, now: Date): MetricSnapshotJob[] {
  const jobs: MetricSnapshotJob[] = [];
  for (let day = 0; day < METRIC_DAYS; day++) {
    const runAt = captureTime(sentAt, day);
    if (runAt.getTime() < now.getTime() - LATE_GRACE_MS) continue;
    jobs.push({ postId, day, runAt, jobId: `metric-${postId}-${sentAt.getTime()}-d${day}` });
  }
  return jobs;
}

export type SnapshotResult =
  | { status: "written"; metrics: number }
  | { status: "skipped"; reason: "missing" | "not_sent" | "no_metrics" };

/**
 * Copy a sent post's latest metrics (refreshed by buffer-sync) into
 * post_metrics_daily for one day. No Buffer call: the sync already read
 * them, so snapshots cost nothing against Buffer's rate limits. Re-running
 * a day overwrites it.
 */
export async function takeMetricSnapshot(
  { db, now = () => new Date() }: { db: Db; now?: () => Date },
  { postId, day }: MetricSnapshotPayload,
): Promise<SnapshotResult> {
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) return { status: "skipped", reason: "missing" };
  if (post.status !== "sent" || !post.sentAt || post.deletedAt) {
    return { status: "skipped", reason: "not_sent" };
  }
  if (!post.metrics?.length || !post.metricsSyncedAt) {
    return { status: "skipped", reason: "no_metrics" };
  }

  const capturedAt = now();
  const t = schema.postMetricsDaily;
  await db
    .insert(t)
    .values(
      post.metrics.map((m) => ({
        postId,
        userId: post.userId,
        day,
        metric: m.name,
        type: m.type,
        unit: m.unit,
        value: m.value,
        capturedAt,
        syncedAt: post.metricsSyncedAt ?? capturedAt,
        bufferUpdatedAt: post.metricsUpdatedAt,
      })),
    )
    .onConflictDoUpdate({
      target: [t.postId, t.day, t.metric],
      set: {
        type: sql`excluded.type`,
        unit: sql`excluded.unit`,
        value: sql`excluded.value`,
        capturedAt: sql`excluded.captured_at`,
        syncedAt: sql`excluded.synced_at`,
        bufferUpdatedAt: sql`excluded.buffer_updated_at`,
      },
    });
  return { status: "written", metrics: post.metrics.length };
}
