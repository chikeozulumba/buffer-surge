import { z } from "zod";
import type { NewsArticle } from "./gdelt.ts";
import { type NewsProvider, type NewsQuery, NewsSourceError, newsKeywords } from "./news.ts";
import { cleanTitle, hostOf, languageName, readJson, validDate } from "./news-common.ts";

// NewsData.io latest news: https://newsdata.io/documentation/#latest-news
// Key goes in the `apikey` query parameter.
export const NEWSDATA_URL = "https://newsdata.io/api/1/latest";

/** NewsData rejects a `q` longer than this. */
export const NEWSDATA_Q_LIMIT = 100;

const SOURCE = "NewsData";

const item = z.object({
  title: z.string(),
  link: z.url(),
  pubDate: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
  source_id: z.string().nullish(),
  source_url: z.string().nullish(),
  language: z.string().nullish(),
});
const body = z.object({ status: z.literal("success"), results: z.array(z.unknown()).optional() });
const errorBody = z.object({
  status: z.literal("error"),
  results: z.object({ message: z.string(), code: z.string().optional() }),
});

/** Parse a latest-news response; results that don't validate are dropped. */
export function parseNewsData(raw: unknown): NewsArticle[] {
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw new NewsSourceError(SOURCE, "Not a NewsData response");
  return (parsed.data.results ?? []).flatMap((r) => {
    const a = item.safeParse(r);
    if (!a.success) return [];
    const title = cleanTitle(a.data.title);
    // pubDate is UTC without a zone marker.
    const seenAt = new Date(`${a.data.pubDate.replace(" ", "T")}Z`);
    const domain = (a.data.source_url && hostOf(a.data.source_url)) ?? hostOf(a.data.link);
    if (!title || !validDate(seenAt) || !domain) return [];
    return [
      {
        url: a.data.link,
        title,
        domain,
        language: a.data.language ? languageName(a.data.language) : "",
        seenAt,
      },
    ];
  });
}

/** Keywords OR'd together, dropping the last ones until `q` fits NewsData's limit. */
export function newsDataQuery(keywords: string[], limit = NEWSDATA_Q_LIMIT): string {
  const words = [...keywords];
  let q = words.join(" OR ");
  while (q.length > limit && words.length > 1) {
    words.pop();
    q = words.join(" OR ");
  }
  return q.slice(0, limit);
}

export function createNewsDataProvider({ apiKey }: { apiKey: string }): NewsProvider {
  return {
    id: "newsdata",
    name: "NewsData.io",
    supports: () => true,
    async fetch(query: NewsQuery) {
      const params = new URLSearchParams({
        apikey: apiKey,
        country: query.country.toLowerCase(),
        q: newsDataQuery(newsKeywords(query.category, query.languages[0] ?? "en")),
        size: String(Math.min(10, Math.max(1, query.max))),
      });
      // NewsData allows up to 5 languages per request.
      if (query.languages.length) params.set("language", query.languages.slice(0, 5).join(","));
      const res = await (query.fetch ?? fetch)(`${NEWSDATA_URL}?${params}`, {
        headers: { accept: "application/json" },
        ...(query.signal ? { signal: query.signal } : {}),
      });
      const json = await readJson(SOURCE, res, {
        apiKey,
        errorMessage: (b) => {
          const e = errorBody.safeParse(b);
          return e.success ? e.data.results.message : undefined;
        },
      });
      return parseNewsData(json).slice(0, query.max);
    },
  };
}
