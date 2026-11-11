import { z } from "zod";
import type { NewsArticle } from "./gdelt.ts";
import { type NewsProvider, type NewsQuery, NewsSourceError, newsKeywords } from "./news.ts";
import { cleanTitle, hostOf, languageName, readJson, validDate } from "./news-common.ts";

// GNews API v4: https://gnews.io/docs/v4
// Key goes in the `apikey` query parameter.
export const GNEWS_TOP_HEADLINES_URL = "https://gnews.io/api/v4/top-headlines";
export const GNEWS_SEARCH_URL = "https://gnews.io/api/v4/search";

const SOURCE = "GNews";

const article = z.object({
  title: z.string(),
  url: z.url(),
  publishedAt: z.string(),
  source: z.object({ name: z.string().optional(), url: z.string().optional() }).optional(),
});
const body = z.object({ totalArticles: z.number().optional(), articles: z.array(z.unknown()) });
const errorBody = z.object({
  errors: z.union([z.array(z.string()), z.record(z.string(), z.string())]),
});

/**
 * Parse a GNews response; articles that don't validate are dropped. GNews
 * doesn't say an article's language, so pass the one that was requested.
 */
export function parseGnews(raw: unknown, language = ""): NewsArticle[] {
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw new NewsSourceError(SOURCE, "Not a GNews response");
  return parsed.data.articles.flatMap((r) => {
    const a = article.safeParse(r);
    if (!a.success) return [];
    const title = cleanTitle(a.data.title);
    const seenAt = new Date(a.data.publishedAt);
    const domain = (a.data.source?.url && hostOf(a.data.source.url)) ?? hostOf(a.data.url);
    if (!title || !validDate(seenAt) || !domain) return [];
    return [{ url: a.data.url, title, domain, language: languageName(language), seenAt }];
  });
}

export function createGnewsProvider({ apiKey }: { apiKey: string }): NewsProvider {
  return {
    id: "gnews",
    name: "GNews",
    supports: () => true,
    async fetch(query: NewsQuery) {
      const lang = query.languages[0] ?? "en";
      const params = new URLSearchParams({
        country: query.country.toLowerCase(),
        lang,
        max: String(Math.min(100, Math.max(1, query.max))),
        apikey: apiKey,
      });
      let base = GNEWS_TOP_HEADLINES_URL;
      if (query.category === "politics") {
        params.set("category", "nation");
      } else {
        base = GNEWS_SEARCH_URL;
        params.set("q", newsKeywords("crisis", lang).join(" OR "));
      }
      const res = await (query.fetch ?? fetch)(`${base}?${params}`, {
        headers: { accept: "application/json" },
        ...(query.signal ? { signal: query.signal } : {}),
      });
      const json = await readJson(SOURCE, res, {
        apiKey,
        errorMessage: (b) => {
          const e = errorBody.safeParse(b);
          if (!e.success) return undefined;
          const list = Array.isArray(e.data.errors) ? e.data.errors : Object.values(e.data.errors);
          return list.join("; ") || "unknown error";
        },
      });
      return parseGnews(json, lang).slice(0, query.max);
    },
  };
}
