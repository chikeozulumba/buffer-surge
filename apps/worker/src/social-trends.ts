import { type Db, schema } from "@surge/db";
import { SOCIAL_TREND_SOURCES, type SocialTrendSource } from "@surge/shared";
import { newsLanguageCodes } from "@surge/shared/country-languages";
import {
  fetchMastodonTrends,
  fetchWikipediaTop,
  fetchYouTubeTrending,
  MASTODON_SERVERS,
  normalizeTerm,
} from "@surge/sources";
import { sql } from "drizzle-orm";

type TrendNews = { title: string; url: string; source: string | null };

/** One trend from any source, ready to store. */
export type TrendInput = {
  term: string;
  /** Searches, posts or views, as the source counts them; null when unknown. */
  traffic: number | null;
  picture?: string | null;
  pictureSource?: string | null;
  news?: TrendNews[];
};

const hourOf = (d: Date) => {
  const h = new Date(d);
  h.setUTCMinutes(0, 0, 0);
  return h;
};

/**
 * Upsert one poll's trends for a source and country (the X poller's rules:
 * a term seen again extends its row; one that had expired starts afresh),
 * and record their traffic in trend_series for trend matching.
 */
export async function storeTrends(
  db: Db,
  {
    source,
    country,
    items,
    polledAt,
    ttlMs,
  }: {
    source: string;
    country: string;
    items: TrendInput[];
    polledAt: Date;
    ttlMs: number;
  },
): Promise<number> {
  const expiresAt = new Date(polledAt.getTime() + ttlMs);
  const t = schema.trends;
  const expired = sql`${t.expiresAt} < ${polledAt.toISOString()}::timestamptz`;
  const byTerm = new Map<string, TrendInput>();
  for (const item of items) {
    const key = normalizeTerm(item.term);
    if (key && !byTerm.has(key)) byTerm.set(key, item);
  }

  await db.transaction(async (tx) => {
    for (const [normalizedTerm, item] of byTerm) {
      const extra = {
        picture: item.picture ?? null,
        pictureSource: item.pictureSource ?? null,
        news: item.news ?? [],
      };
      await tx
        .insert(t)
        .values({
          source,
          country,
          term: item.term,
          normalizedTerm,
          approxTraffic: item.traffic,
          startedAt: polledAt,
          firstSeenAt: polledAt,
          lastSeenAt: polledAt,
          expiresAt,
          ...extra,
        })
        .onConflictDoUpdate({
          target: [t.source, t.country, t.normalizedTerm],
          set: {
            term: item.term,
            approxTraffic: item.traffic,
            startedAt: sql`case when ${expired} then excluded.started_at else ${t.startedAt} end`,
            firstSeenAt: sql`case when ${expired} then excluded.first_seen_at else ${t.firstSeenAt} end`,
            lastSeenAt: polledAt,
            expiresAt,
            ...extra,
          },
        });
    }
    const points = [...byTerm].flatMap(([normalizedTerm, i]) =>
      i.traffic === null
        ? []
        : [{ ts: hourOf(polledAt), source, country, normalizedTerm, value: i.traffic }],
    );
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
  return byTerm.size;
}

export type SocialTrendsDeps = {
  db: Db;
  /** YouTube Data API key; without it, YouTube isn't polled. */
  youtubeApiKey?: string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
};

/** Whether a source can be polled for a country with the keys at hand. */
export function socialSourceCovers(
  source: SocialTrendSource,
  country: string,
  { youtubeApiKey }: Pick<SocialTrendsDeps, "youtubeApiKey"> = {},
): boolean {
  if (source === "mastodon") return country in MASTODON_SERVERS;
  if (source === "youtube") return !!youtubeApiKey;
  return true;
}

/** Poll one free trend source for one country into the trends table. */
export async function pollSocialTrends(
  deps: SocialTrendsDeps,
  source: SocialTrendSource,
  country: string,
): Promise<{ source: string; country: string; items: number; skipped?: string }> {
  const { db, fetch: f, now = () => new Date() } = deps;
  if (!socialSourceCovers(source, country, deps)) {
    return { source, country, items: 0, skipped: "not covered" };
  }
  const { ttlMs, max } = SOCIAL_TREND_SOURCES[source];
  const polledAt = now();
  const opts = { ...(f ? { fetch: f } : {}), signal: AbortSignal.timeout(30_000), max };
  let items: TrendInput[];

  if (source === "wikipedia") {
    const top = await fetchWikipediaTop(country, {
      ...opts,
      languages: newsLanguageCodes(country),
      now: polledAt,
    });
    items = top.items.map((a) => ({
      term: a.title,
      traffic: a.views,
      news: [{ title: `${a.title} on Wikipedia`, url: a.url, source: a.project }],
    }));
  } else if (source === "mastodon") {
    const server = MASTODON_SERVERS[country] ?? "mastodon.social";
    const tags = await fetchMastodonTrends(server, opts);
    items = tags.map((tag) => ({
      term: `#${tag.name}`,
      traffic: tag.uses,
      news: [{ title: `#${tag.name} on ${server}`, url: tag.url, source: server }],
    }));
  } else {
    const videos = await fetchYouTubeTrending(country, {
      ...opts,
      apiKey: deps.youtubeApiKey ?? "",
    });
    items = videos.map((v) => ({
      term: v.title,
      traffic: v.views,
      picture: v.thumbnail,
      pictureSource: v.channel,
      news: [
        { title: v.title, url: `https://www.youtube.com/watch?v=${v.videoId}`, source: v.channel },
      ],
    }));
  }

  const stored = await storeTrends(db, { source, country, items, polledAt, ttlMs });
  return { source, country, items: stored };
}
