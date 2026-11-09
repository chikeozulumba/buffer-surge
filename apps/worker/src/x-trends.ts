import { type Db, schema } from "@surge/db";
import { X_SOURCE, X_TREND_TTL_MS, X_TRENDS_PER_POLL, X_WOEIDS } from "@surge/shared";
import { fetchXTrends, normalizeTerm } from "@surge/sources";
import { sql } from "drizzle-orm";

const hourOf = (d: Date) => {
  const h = new Date(d);
  h.setUTCMinutes(0, 0, 0);
  return h;
};

/**
 * Poll X's trends for one country and store them beside Google's (source
 * "x"): the forecast's trend matching and the country view read both. X
 * doesn't say when a trend started, so its first sighting stands in.
 */
export async function pollXTrends(
  {
    db,
    bearerToken,
    fetch: f,
    now = () => new Date(),
  }: { db: Db; bearerToken: string; fetch?: typeof fetch; now?: () => Date },
  country: string,
  woeid: number | undefined = X_WOEIDS[country],
) {
  if (woeid === undefined) return { country, items: 0, skipped: "unsupported" as const };
  const polledAt = now();
  const items = await fetchXTrends(woeid, {
    bearerToken,
    max: X_TRENDS_PER_POLL,
    ...(f ? { fetch: f } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const expiresAt = new Date(polledAt.getTime() + X_TREND_TTL_MS);
  const t = schema.trends;
  const expired = sql`${t.expiresAt} < ${polledAt.toISOString()}::timestamptz`;
  const byTerm = new Map(items.map((i) => [normalizeTerm(i.name), i]));
  byTerm.delete("");

  await db.transaction(async (tx) => {
    for (const [normalizedTerm, item] of byTerm) {
      await tx
        .insert(t)
        .values({
          source: X_SOURCE,
          country,
          term: item.name,
          normalizedTerm,
          approxTraffic: item.postCount,
          startedAt: polledAt,
          firstSeenAt: polledAt,
          lastSeenAt: polledAt,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: [t.source, t.country, t.normalizedTerm],
          set: {
            term: item.name,
            approxTraffic: item.postCount,
            startedAt: sql`case when ${expired} then excluded.started_at else ${t.startedAt} end`,
            firstSeenAt: sql`case when ${expired} then excluded.first_seen_at else ${t.firstSeenAt} end`,
            lastSeenAt: polledAt,
            expiresAt,
          },
        });
    }
    const points = [...byTerm]
      .filter(([, i]) => i.postCount !== null)
      .map(([normalizedTerm, i]) => ({
        ts: hourOf(polledAt),
        source: X_SOURCE,
        country,
        normalizedTerm,
        value: i.postCount ?? 0,
      }));
    if (points.length) {
      const s = schema.trendSeries;
      await tx
        .insert(s)
        .values(points)
        .onConflictDoUpdate({
          target: [s.source, s.country, s.normalizedTerm, s.ts],
          set: { value: sql`excluded.value` },
        });
    }
  });
  return { country, items: byTerm.size };
}
