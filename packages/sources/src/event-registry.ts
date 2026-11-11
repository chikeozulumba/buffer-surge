import { z } from "zod";
import type { NewsArticle } from "./gdelt.ts";
import { type NewsProvider, type NewsQuery, NewsSourceError, newsKeywords } from "./news.ts";
import { cleanTitle, daysAgo, hostOf, languageName, readJson, validDate } from "./news-common.ts";

// Event Registry (newsapi.ai) article search: https://newsapi.ai/documentation?tab=searchArticles
// POST JSON; the key travels in the body as `apiKey`.
export const EVENT_REGISTRY_ARTICLES_URL = "https://eventregistry.org/api/v1/article/getArticles";

export const EVENT_REGISTRY_POLITICS_CATEGORY = "dmoz/Society/Politics";

/** ISO 639-1 → the ISO 639-3 codes Event Registry uses. */
export const EVENT_REGISTRY_LANGS: Readonly<Record<string, string>> = {
  en: "eng",
  de: "deu",
  fr: "fra",
  es: "spa",
  pt: "por",
  hi: "hin",
};

const SOURCE = "Event Registry";

const article = z.object({
  title: z.string(),
  url: z.url(),
  dateTimePub: z.string(),
  source: z.object({ uri: z.string().optional() }).optional(),
  lang: z.string().optional(),
});
const body = z.object({
  articles: z.object({ results: z.array(z.unknown()).optional() }),
});
const errorBody = z.object({ error: z.string() });

/** "United States" → "http://en.wikipedia.org/wiki/United_States". */
export const eventRegistryLocation = (countryName: string): string =>
  `http://en.wikipedia.org/wiki/${countryName.trim().replace(/\s+/g, "_")}`;

/** Parse a getArticles response; articles that don't validate are dropped. */
export function parseEventRegistry(raw: unknown): NewsArticle[] {
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw new NewsSourceError(SOURCE, "Not an Event Registry article list");
  return (parsed.data.articles.results ?? []).flatMap((r) => {
    const a = article.safeParse(r);
    if (!a.success) return [];
    const title = cleanTitle(a.data.title);
    const seenAt = new Date(a.data.dateTimePub);
    const uri = a.data.source?.uri?.trim().replace(/^www\./, "");
    const domain = uri || hostOf(a.data.url);
    if (!title || !validDate(seenAt) || !domain) return [];
    return [{ url: a.data.url, title, domain, language: languageName(a.data.lang ?? ""), seenAt }];
  });
}

export function createEventRegistryProvider({ apiKey }: { apiKey: string }): NewsProvider {
  return {
    id: "event_registry",
    name: "Event Registry",
    supports: () => true,
    async fetch(query: NewsQuery) {
      const lang = query.languages.flatMap((l) => {
        const code = EVENT_REGISTRY_LANGS[l.toLowerCase()];
        return code ? [code] : [];
      });
      const request: Record<string, unknown> = {
        apiKey,
        action: "getArticles",
        sourceLocationUri: eventRegistryLocation(query.countryName),
        articlesSortBy: "date",
        articlesCount: Math.min(100, Math.max(1, query.max)),
        resultType: "articles",
        dateStart: daysAgo(2),
      };
      if (lang.length) request.lang = lang;
      if (query.category === "politics") {
        request.categoryUri = EVENT_REGISTRY_POLITICS_CATEGORY;
      } else {
        const languages = query.languages.length ? query.languages : ["en"];
        request.keyword = [...new Set(languages.flatMap((l) => newsKeywords("crisis", l)))];
        request.keywordOper = "or";
      }
      const res = await (query.fetch ?? fetch)(EVENT_REGISTRY_ARTICLES_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(request),
        ...(query.signal ? { signal: query.signal } : {}),
      });
      const json = await readJson(SOURCE, res, {
        apiKey,
        errorMessage: (b) => {
          const e = errorBody.safeParse(b);
          return e.success ? e.data.error : undefined;
        },
      });
      return parseEventRegistry(json).slice(0, query.max);
    },
  };
}
