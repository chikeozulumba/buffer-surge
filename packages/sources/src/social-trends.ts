import { z } from "zod";

// Free, keyless "what people are paying attention to" signals:
// Wikipedia's most-read articles per country, Mastodon servers' trending
// hashtags, Bluesky's trending topics and Hacker News' front page.
// Read-only GETs; Wikimedia asks for a User-Agent with a contact.
export const SOURCES_USER_AGENT =
  "Forecast/1.0 (https://postforecast.xyz; privacy@postforecast.xyz)";

export class SocialTrendsError extends Error {
  readonly source: string;
  readonly status: number | undefined;
  constructor(source: string, message: string, status?: number) {
    super(message);
    this.name = "SocialTrendsError";
    this.source = source;
    this.status = status;
  }
}

type Opts = { fetch?: typeof fetch; signal?: AbortSignal };

async function getJson(source: string, url: string, { fetch: f = fetch, signal }: Opts) {
  const res = await f(url, {
    headers: { accept: "application/json", "user-agent": SOURCES_USER_AGENT },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new SocialTrendsError(source, `${source} responded ${res.status}`, res.status);
  try {
    return (await res.json()) as unknown;
  } catch {
    throw new SocialTrendsError(source, `${source} returned a non-JSON response`, res.status);
  }
}

// ── Wikipedia ───────────────────────────────────────────────────────────

/** Most-read articles by readers in one country, per day (Wikimedia REST API). */
export const WIKIPEDIA_TOP_URL =
  "https://wikimedia.org/api/rest_v1/metrics/pageviews/top-per-country";

export type WikipediaTrend = {
  /** "Jensen Huang" (underscores as spaces). */
  title: string;
  /** e.g. "en.wikipedia". */
  project: string;
  /** Wikimedia rounds counts up to protect privacy ("views_ceil"). */
  views: number;
  rank: number;
  url: string;
};

/** Front pages and searches top every list; they aren't news. */
const MAIN_PAGES = new Set([
  "Main_Page",
  "メインページ",
  "Заглавная_страница",
  "首页",
  "Hauptseite",
  "Accueil_principal",
  "Página_principal",
  "Pagina_principale",
  "Strona_główna",
  "Hoofdpagina",
  "Portada",
  "Anasayfa",
  "मुखपृष्ठ",
  "-",
]);

const wikiBody = z.object({
  items: z
    .array(
      z.object({
        articles: z.array(
          z.object({
            article: z.string(),
            project: z.string(),
            views_ceil: z.number().int().nonnegative(),
            rank: z.number().int().positive(),
          }),
        ),
      }),
    )
    .min(1),
});

/**
 * Parse a top-per-country response: Wikipedia articles only (no other
 * namespaces, front pages or other Wikimedia projects), and only in the
 * given languages when there are any.
 */
export function parseWikipediaTop(body: unknown, languages: string[] = []): WikipediaTrend[] {
  const parsed = wikiBody.safeParse(body);
  if (!parsed.success) throw new SocialTrendsError("wikipedia", "Not a Wikipedia top list");
  const projects = new Set(languages.map((l) => `${l}.wikipedia`));
  return (parsed.data.items[0]?.articles ?? []).flatMap((a) => {
    if (!a.project.endsWith(".wikipedia")) return [];
    if (projects.size && !projects.has(a.project)) return [];
    if (a.article.includes(":") || MAIN_PAGES.has(a.article)) return [];
    return [
      {
        title: a.article.replaceAll("_", " "),
        project: a.project,
        views: a.views_ceil,
        rank: a.rank,
        url: `https://${a.project}.org/wiki/${encodeURIComponent(a.article)}`,
      },
    ];
  });
}

const ymd = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "/");

/**
 * Yesterday's most-read articles in a country (UTC). Wikimedia publishes a
 * day's list some hours after it ends, so a missing day falls back to the one before.
 */
export async function fetchWikipediaTop(
  country: string,
  {
    languages = [],
    max = 25,
    now = new Date(),
    ...opts
  }: Opts & { languages?: string[]; max?: number; now?: Date } = {},
): Promise<{ day: string; items: WikipediaTrend[] }> {
  const day = 24 * 3_600_000;
  for (const back of [1, 2]) {
    const date = ymd(new Date(now.getTime() - back * day));
    try {
      const body = await getJson(
        "wikipedia",
        `${WIKIPEDIA_TOP_URL}/${country.toUpperCase()}/all-access/${date}`,
        opts,
      );
      return {
        day: date.replaceAll("/", "-"),
        items: parseWikipediaTop(body, languages).slice(0, max),
      };
    } catch (err) {
      if (back === 1 && err instanceof SocialTrendsError && err.status === 404) continue;
      throw err;
    }
  }
  throw new SocialTrendsError("wikipedia", "No Wikipedia top list for the last two days", 404);
}

// ── Mastodon ────────────────────────────────────────────────────────────

/**
 * A large general-purpose server per country, whose trending hashtags stand
 * in for that country's Mastodon. mastodon.social is the biggest and English-led.
 */
export const MASTODON_SERVERS: Readonly<Record<string, string>> = {
  US: "mastodon.social",
  GB: "mastodonapp.uk",
  CA: "mstdn.ca",
  AU: "aus.social",
  DE: "troet.cafe",
  FR: "piaille.fr",
  BR: "masto.donte.com.br",
};

export type MastodonTrend = {
  /** The hashtag without "#". */
  name: string;
  url: string;
  /** Posts using it today, and the accounts posting them. */
  uses: number;
  accounts: number;
};

const mastodonTag = z.object({
  name: z.string().min(1),
  url: z.url(),
  history: z
    .array(z.object({ uses: z.coerce.number().int(), accounts: z.coerce.number().int() }))
    .min(1),
});

export function parseMastodonTrends(body: unknown): MastodonTrend[] {
  if (!Array.isArray(body)) throw new SocialTrendsError("mastodon", "Not a Mastodon trends list");
  return body.flatMap((t) => {
    const r = mastodonTag.safeParse(t);
    const today = r.success ? r.data.history[0] : undefined;
    return r.success && today
      ? [{ name: r.data.name, url: r.data.url, uses: today.uses, accounts: today.accounts }]
      : [];
  });
}

export async function fetchMastodonTrends(
  server: string,
  { max = 20, ...opts }: Opts & { max?: number } = {},
): Promise<MastodonTrend[]> {
  const body = await getJson(
    "mastodon",
    `https://${server}/api/v1/trends/tags?limit=${Math.min(20, max)}`,
    opts,
  );
  return parseMastodonTrends(body).slice(0, max);
}

// ── Bluesky ─────────────────────────────────────────────────────────────

/** Bluesky's trending topics (worldwide, mostly English). The API is "unspecced": it may change. */
export const BLUESKY_TRENDING_URL =
  "https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics";

export type BlueskyTrend = { topic: string; description: string | null; url: string };

const blueskyBody = z.object({
  topics: z.array(
    z.object({
      topic: z.string().min(1),
      displayName: z.string().optional(),
      description: z.string().optional(),
      link: z.string().startsWith("/"),
    }),
  ),
});

export function parseBlueskyTrending(body: unknown): BlueskyTrend[] {
  const parsed = blueskyBody.safeParse(body);
  if (!parsed.success) throw new SocialTrendsError("bluesky", "Not a Bluesky trending list");
  return parsed.data.topics.map((t) => ({
    topic: (t.displayName ?? t.topic).trim(),
    description: t.description?.trim() || null,
    url: `https://bsky.app${t.link}`,
  }));
}

export async function fetchBlueskyTrending({
  max = 15,
  ...opts
}: Opts & { max?: number } = {}): Promise<BlueskyTrend[]> {
  const body = await getJson("bluesky", `${BLUESKY_TRENDING_URL}?limit=${Math.min(25, max)}`, opts);
  return parseBlueskyTrending(body).slice(0, max);
}

// ── Hacker News ─────────────────────────────────────────────────────────

/** Hacker News' official Firebase API (worldwide; a tech audience). */
export const HACKER_NEWS_URL = "https://hacker-news.firebaseio.com/v0";

export type HackerNewsStory = {
  id: number;
  title: string;
  url: string;
  points: number;
  comments: number;
  postedAt: Date;
};

const hnItem = z.object({
  id: z.number().int(),
  type: z.literal("story"),
  title: z.string().min(1),
  url: z.url().optional(),
  score: z.number().int().nonnegative(),
  descendants: z.number().int().nonnegative().optional(),
  time: z.number().int().positive(),
  dead: z.boolean().optional(),
  deleted: z.boolean().optional(),
});

/** A front-page item, or null for jobs, polls, deleted or dead items. */
export function parseHackerNewsItem(body: unknown): HackerNewsStory | null {
  const r = hnItem.safeParse(body);
  if (!r.success || r.data.dead || r.data.deleted) return null;
  return {
    id: r.data.id,
    title: r.data.title.trim(),
    // Ask HN and the like have no link: point at the discussion.
    url: r.data.url ?? `https://news.ycombinator.com/item?id=${r.data.id}`,
    points: r.data.score,
    comments: r.data.descendants ?? 0,
    postedAt: new Date(r.data.time * 1000),
  };
}

/** The front page's top stories, read a few at a time. */
export async function fetchHackerNewsTop({
  max = 20,
  ...opts
}: Opts & { max?: number } = {}): Promise<HackerNewsStory[]> {
  const ids = z
    .array(z.number().int())
    .safeParse(await getJson("hackernews", `${HACKER_NEWS_URL}/topstories.json`, opts));
  if (!ids.success) throw new SocialTrendsError("hackernews", "Not a Hacker News story list");
  const out: HackerNewsStory[] = [];
  const wanted = ids.data.slice(0, Math.ceil(max * 1.5));
  for (let i = 0; i < wanted.length && out.length < max; i += 6) {
    const batch = await Promise.all(
      wanted
        .slice(i, i + 6)
        .map((id) => getJson("hackernews", `${HACKER_NEWS_URL}/item/${id}.json`, opts)),
    );
    for (const b of batch) {
      const story = parseHackerNewsItem(b);
      if (story && out.length < max) out.push(story);
    }
  }
  return out;
}
