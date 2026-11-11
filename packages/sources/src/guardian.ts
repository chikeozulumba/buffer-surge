import { z } from "zod";
import type { NewsArticle } from "./gdelt.ts";
import { type NewsProvider, type NewsQuery, NewsSourceError, newsKeywords } from "./news.ts";
import { cleanTitle, daysAgo, readJson, validDate } from "./news-common.ts";

// The Guardian Open Platform content search: https://open-platform.theguardian.com/documentation/search
// Key goes in the `api-key` query parameter.
export const GUARDIAN_SEARCH_URL = "https://content.guardianapis.com/search";

/** Countries with a Guardian production office, and that office's id. */
export const GUARDIAN_OFFICES: Readonly<Record<string, string>> = { GB: "uk", US: "us", AU: "aus" };

const SOURCE = "Guardian";

const result = z.object({
  webTitle: z.string(),
  webUrl: z.url(),
  webPublicationDate: z.string(),
  sectionName: z.string().optional(),
});
const body = z.object({
  response: z.object({ status: z.literal("ok"), results: z.array(z.unknown()).optional() }),
});
const errorBody = z.object({
  response: z.object({ message: z.string() }).optional(),
  message: z.string().optional(),
});

/** Parse a search response; results that don't validate are dropped. */
export function parseGuardian(raw: unknown): NewsArticle[] {
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw new NewsSourceError(SOURCE, "Not a Guardian search response");
  return (parsed.data.response.results ?? []).flatMap((r) => {
    const item = result.safeParse(r);
    if (!item.success) return [];
    const title = cleanTitle(item.data.webTitle);
    const seenAt = new Date(item.data.webPublicationDate);
    if (!title || !validDate(seenAt)) return [];
    return [
      { url: item.data.webUrl, title, domain: "theguardian.com", language: "English", seenAt },
    ];
  });
}

export function createGuardianProvider({ apiKey }: { apiKey: string }): NewsProvider {
  return {
    id: "guardian",
    name: "The Guardian",
    supports: (country) => country.toUpperCase() in GUARDIAN_OFFICES,
    async fetch(query: NewsQuery) {
      const office = GUARDIAN_OFFICES[query.country.toUpperCase()];
      if (!office) return [];
      const params = new URLSearchParams({
        "api-key": apiKey,
        "production-office": office,
        "order-by": "newest",
        "from-date": daysAgo(2),
        "page-size": String(Math.min(50, Math.max(1, query.max))),
      });
      const keywords = newsKeywords(query.category, "en").join(" OR ");
      if (query.category === "politics") {
        // The politics section is UK politics; US and Australian politics
        // live in us-news and australia-news, narrowed by keyword.
        if (office === "us" || office === "aus") {
          params.set("section", office === "us" ? "us-news" : "australia-news");
          params.set("q", keywords);
        } else {
          params.set("section", "politics");
        }
      } else {
        params.set("q", keywords);
      }
      const res = await (query.fetch ?? fetch)(`${GUARDIAN_SEARCH_URL}?${params}`, {
        headers: { accept: "application/json" },
        ...(query.signal ? { signal: query.signal } : {}),
      });
      const json = await readJson(SOURCE, res, {
        apiKey,
        errorMessage: (b) => {
          const e = errorBody.safeParse(b);
          return e.success ? (e.data.response?.message ?? e.data.message) : undefined;
        },
      });
      return parseGuardian(json).slice(0, query.max);
    },
  };
}
