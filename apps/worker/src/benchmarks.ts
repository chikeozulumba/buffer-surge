import { type Db, schema } from "@surge/db";
import {
  BENCHMARK_MAX_POSTS,
  BENCHMARK_MIN_ACCOUNTS,
  BENCHMARK_WINDOW_MS,
  contentType,
  daypart,
  percentile,
} from "@surge/shared";
import { sql } from "drizzle-orm";

type Row = {
  user_id: string;
  service: string;
  metric: string;
  value: number;
  sent_at: Date | string;
  timezone: string | null;
  text: string;
  mimes: string[] | null;
};

/**
 * Rebuild the anonymised benchmarks from opted-in users' sent posts: each
 * post's day-7 total, grouped by platform, metric, content type and posting
 * time (plus coarser groups). Each account adds at most its 50 latest posts,
 * and only groups with 20+ accounts are kept: the table never holds a figure
 * that one account could be read from.
 */
export async function rebuildBenchmarks({
  db,
  now = () => new Date(),
}: {
  db: Db;
  now?: () => Date;
}) {
  const at = now();
  const since = new Date(at.getTime() - BENCHMARK_WINDOW_MS);
  const rows = (await db.execute(sql`
    select user_id, service, metric, value, sent_at, timezone, text, mimes from (
      select p.user_id, p.service, m.metric, m.value, p.sent_at, c.timezone, p.text,
             array(select a ->> 'mimeType' from jsonb_array_elements(p.assets) a) as mimes,
             row_number() over (partition by p.user_id, p.service, m.metric order by p.sent_at desc) as n
        from posts p
        join post_metrics_daily m on m.post_id = p.id and m.day = 7
        join buffer_channels c on c.id = p.channel_id
        join user_preferences up on up.user_id = p.user_id and up.share_benchmarks
       where p.sent_at >= ${since.toISOString()}::timestamptz and p.deleted_at is null
    ) ranked
    where n <= ${BENCHMARK_MAX_POSTS}
  `)) as unknown as Row[];

  type Group = { users: Set<string>; values: number[] };
  const groups = new Map<string, Group>();
  const add = (key: string, r: Row) => {
    const g = groups.get(key) ?? { users: new Set(), values: [] };
    g.users.add(r.user_id);
    g.values.push(r.value);
    groups.set(key, g);
  };
  for (const r of rows) {
    const type = contentType(
      (r.mimes ?? []).filter((m): m is string => typeof m === "string"),
      r.text,
    );
    const part = daypart(new Date(r.sent_at), r.timezone);
    const base = `${r.service}|${r.metric}`;
    add(`${base}|${type}|${part}`, r);
    add(`${base}|${type}|any`, r);
    add(`${base}|any|any`, r);
  }

  const kept = [...groups].flatMap(([key, g]) => {
    if (g.users.size < BENCHMARK_MIN_ACCOUNTS) return [];
    const [service = "", metric = "", type = "any", part = "any"] = key.split("|");
    const sorted = [...g.values].sort((a, b) => a - b);
    return [
      {
        service,
        metric,
        contentType: type,
        daypart: part,
        accounts: g.users.size,
        posts: sorted.length,
        p25: percentile(sorted, 0.25),
        p50: percentile(sorted, 0.5),
        p75: percentile(sorted, 0.75),
        computedAt: at,
      },
    ];
  });
  await db.transaction(async (tx) => {
    await tx.delete(schema.benchmarks);
    if (kept.length) await tx.insert(schema.benchmarks).values(kept);
  });
  return { posts: rows.length, groups: groups.size, kept: kept.length };
}
