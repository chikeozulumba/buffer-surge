import { z } from "zod";
import type { NewsArticle } from "./gdelt.ts";
import { type NewsProvider, type NewsQuery, NewsSourceError, newsKeywords } from "./news.ts";
import { cleanTitle, readJson, validDate } from "./news-common.ts";

// NYT Top Stories v2: https://developer.nytimes.com/docs/top-stories-product/1/overview
// GET {base}/{section}.json?api-key=…
export const NYT_TOP_STORIES_URL = "https://api.nytimes.com/svc/topstories/v2";

const SOURCE = "NYT";

const story = z.object({
  title: z.string(),
  abstract: z.string().optional(),
  url: z.string(),
  published_date: z.string(),
});
const body = z.object({ status: z.literal("OK"), results: z.array(z.unknown()).optional() });
const errorBody = z.object({
  fault: z.object({ faultstring: z.string() }).optional(),
  message: z.string().optional(),
});

type Story = NewsArticle & { abstract: string };

function parseStories(raw: unknown): Story[] {
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw new NewsSourceError(SOURCE, "Not an NYT Top Stories response");
  return (parsed.data.results ?? []).flatMap((r) => {
    const item = story.safeParse(r);
    if (!item.success) return [];
    const title = cleanTitle(item.data.title);
    const url = item.data.url.trim();
    const seenAt = new Date(item.data.published_date);
    if (!title || !URL.canParse(url) || !validDate(seenAt)) return [];
    return [
      {
        url,
        title,
        domain: "nytimes.com",
        language: "English",
        seenAt,
        abstract: cleanTitle(item.data.abstract ?? ""),
      },
    ];
  });
}

/** Parse a Top Stories response; stories without a title, URL or valid date are dropped. */
export function parseNyt(raw: unknown): NewsArticle[] {
  return parseStories(raw).map(({ abstract: _abstract, ...a }) => a);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether the text mentions a crisis word at a word start ("floods" matches "flood"). */
export function mentionsCrisis(text: string): boolean {
  const words = newsKeywords("crisis", "en").map(escapeRe).join("|");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words})`, "iu").test(text);
}

export function createNytProvider({ apiKey }: { apiKey: string }): NewsProvider {
  return {
    id: "nyt",
    name: "The New York Times",
    supports: (country) => country.toUpperCase() === "US",
    async fetch(query: NewsQuery) {
      if (query.country.toUpperCase() !== "US") return [];
      const section = query.category === "politics" ? "politics" : "us";
      const params = new URLSearchParams({ "api-key": apiKey });
      const res = await (query.fetch ?? fetch)(`${NYT_TOP_STORIES_URL}/${section}.json?${params}`, {
        headers: { accept: "application/json" },
        ...(query.signal ? { signal: query.signal } : {}),
      });
      const json = await readJson(SOURCE, res, {
        apiKey,
        errorMessage: (b) => {
          const e = errorBody.safeParse(b);
          return e.success ? (e.data.fault?.faultstring ?? e.data.message) : undefined;
        },
      });
      const stories = parseStories(json);
      const kept =
        query.category === "crisis"
          ? stories.filter((s) => mentionsCrisis(`${s.title} ${s.abstract}`))
          : stories;
      return kept.slice(0, query.max).map(({ abstract: _abstract, ...a }) => a);
    },
  };
}
