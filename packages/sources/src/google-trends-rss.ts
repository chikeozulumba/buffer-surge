import { z } from "zod";

// Google Trends "Trending Now" RSS feed: the only Google Trends source Surge
// uses. Never scrape trends.google.com pages.
export const TRENDING_NOW_RSS_URL = "https://trends.google.com/trending/rss";

export const trendingNewsItem = z.object({
  title: z.string().min(1),
  url: z.url(),
  source: z.string().nullable(),
  picture: z.url().nullable(),
});
export type TrendingNewsItem = z.infer<typeof trendingNewsItem>;

export const trendingItem = z.object({
  title: z.string().min(1),
  /** Lower bound of Google's "500+" style search count. */
  approxTraffic: z.number().int().nonnegative().nullable(),
  /** When the search started trending (the item's pubDate). */
  startedAt: z.date(),
  picture: z.url().nullable(),
  pictureSource: z.string().nullable(),
  news: z.array(trendingNewsItem),
});
export type TrendingItem = z.infer<typeof trendingItem>;

export class TrendsFeedError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "TrendsFeedError";
    this.status = status;
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** An RSS text node: CDATA unwrapped, entities decoded, trimmed. */
export function decode(raw: string): string {
  const cdata = raw.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return (cdata[1] ?? "").trim();
  return raw
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ent: string) => {
      if (ent[0] === "#") {
        const code =
          ent[1]?.toLowerCase() === "x" ? parseInt(ent.slice(2), 16) : Number(ent.slice(1));
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      return ENTITIES[ent.toLowerCase()] ?? whole;
    })
    .trim();
}

const escapeTag = (tag: string) => tag.replace(":", "\\:");

/** Text of the first `<tag>` in `xml`, or null if it's missing or empty (`<tag/>`). */
function text(xml: string, tag: string): string | null {
  const m = xml.match(
    new RegExp(`<${escapeTag(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeTag(tag)}>`),
  );
  const value = m?.[1] !== undefined ? decode(m[1]) : "";
  return value === "" ? null : value;
}

/** Every `<tag>…</tag>` block's inner XML. */
function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${escapeTag(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeTag(tag)}>`, "g");
  return [...xml.matchAll(re)].map((m) => m[1] ?? "");
}

const url = (s: string | null) => (s && z.url().safeParse(s).success ? s : null);

/** "2,000+" → 2000. */
function traffic(s: string | null): number | null {
  if (!s) return null;
  const n = Number(s.replace(/[^\d]/g, ""));
  return Number.isFinite(n) && s.match(/\d/) ? n : null;
}

/**
 * Parse a Trending Now RSS document. Items that don't validate are dropped
 * (one odd entry shouldn't hide the other nine); a document that isn't the
 * feed at all throws.
 */
export function parseTrendingNowRss(xml: string): TrendingItem[] {
  if (!/<rss[\s>]/.test(xml) || !/<channel[\s>]/.test(xml)) {
    throw new TrendsFeedError("Not a Trending Now RSS document");
  }
  const items: TrendingItem[] = [];
  for (const item of blocks(xml, "item")) {
    const news = blocks(item, "ht:news_item").flatMap((n) => {
      const parsed = trendingNewsItem.safeParse({
        title: text(n, "ht:news_item_title"),
        url: text(n, "ht:news_item_url"),
        source: text(n, "ht:news_item_source"),
        picture: url(text(n, "ht:news_item_picture")),
      });
      return parsed.success ? [parsed.data] : [];
    });
    // The item's own news blocks are nested, so strip them before reading the item's fields.
    const head = item.replace(/<ht:news_item(?:\s[^>]*)?>[\s\S]*?<\/ht:news_item>/g, "");
    const pubDate = text(head, "pubDate");
    const parsed = trendingItem.safeParse({
      title: text(head, "title"),
      approxTraffic: traffic(text(head, "ht:approx_traffic")),
      startedAt: pubDate ? new Date(pubDate) : undefined,
      picture: url(text(head, "ht:picture")),
      pictureSource: text(head, "ht:picture_source"),
      news,
    });
    if (parsed.success && !Number.isNaN(parsed.data.startedAt.getTime())) items.push(parsed.data);
  }
  return items;
}

/** Fetch and parse the Trending Now feed for one country (ISO 3166-1 alpha-2). */
export async function fetchTrendingNow(
  country: string,
  { fetch: f = fetch, signal }: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<TrendingItem[]> {
  const res = await f(`${TRENDING_NOW_RSS_URL}?geo=${encodeURIComponent(country.toUpperCase())}`, {
    headers: { accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8" },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new TrendsFeedError(`Trending Now RSS responded ${res.status}`, res.status);
  return parseTrendingNowRss(await res.text());
}
