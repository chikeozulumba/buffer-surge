import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  createEventRegistryProvider,
  EVENT_REGISTRY_ARTICLES_URL,
  parseEventRegistry,
} from "./event-registry.ts";
import {
  createGnewsProvider,
  GNEWS_SEARCH_URL,
  GNEWS_TOP_HEADLINES_URL,
  parseGnews,
} from "./gnews.ts";
import { createGuardianProvider, GUARDIAN_SEARCH_URL, parseGuardian } from "./guardian.ts";
import { type NewsQuery, NewsSourceError } from "./news.ts";
import { createNewsDataProvider, NEWSDATA_URL, newsDataQuery, parseNewsData } from "./newsdata.ts";
import { createNytProvider, NYT_TOP_STORIES_URL, parseNyt } from "./nyt.ts";
import {
  fetchYouTubeTrending,
  parseYouTubeTrending,
  YOUTUBE_VIDEOS_URL,
  YouTubeTrendingError,
} from "./youtube-trending.ts";

const KEY = "sekret-key-123";
const load = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

const mockFetch = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => Response.json(body, { status }));

const urlOf = (f: ReturnType<typeof mockFetch>): URL => new URL(String(f.mock.calls[0]?.[0]));

const query = (over: Partial<NewsQuery> = {}): NewsQuery => ({
  country: "US",
  countryName: "United States",
  languages: ["en"],
  category: "politics",
  max: 10,
  ...over,
});

async function expectKeylessError(p: Promise<unknown>, status: number) {
  const err: unknown = await p.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(NewsSourceError);
  expect(err).toMatchObject({ status });
  expect(String((err as Error).message)).not.toContain(KEY);
}

describe("Guardian", () => {
  it("parses results and drops invalid ones", async () => {
    const articles = parseGuardian(await load("guardian-politics-uk.json"));
    expect(articles).toHaveLength(3);
    expect(articles[0]).toEqual({
      url: "https://www.theguardian.com/politics/2026/nov/10/starmer-faces-backbench-revolt-over-welfare-bill",
      title: "Starmer faces backbench revolt over welfare bill",
      domain: "theguardian.com",
      language: "English",
      seenAt: new Date("2026-11-10T18:42:11Z"),
    });
  });

  it("supports only production-office countries", () => {
    const p = createGuardianProvider({ apiKey: KEY });
    expect(["GB", "us", "AU"].map(p.supports)).toEqual([true, true, true]);
    expect(p.supports("NG")).toBe(false);
  });

  it("asks for UK politics by section and office", async () => {
    const f = mockFetch(await load("guardian-politics-uk.json"));
    const out = await createGuardianProvider({ apiKey: KEY }).fetch(
      query({ country: "GB", countryName: "United Kingdom", max: 2, fetch: f }),
    );
    expect(out).toHaveLength(2);
    const url = urlOf(f);
    expect(`${url.origin}${url.pathname}`).toBe(GUARDIAN_SEARCH_URL);
    expect(url.searchParams.get("section")).toBe("politics");
    expect(url.searchParams.get("production-office")).toBe("uk");
    expect(url.searchParams.get("order-by")).toBe("newest");
    expect(url.searchParams.get("from-date")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(url.searchParams.get("page-size")).toBe("2");
    expect(url.searchParams.get("api-key")).toBe(KEY);
    expect(url.searchParams.has("q")).toBe(false);
  });

  it("uses us-news with keywords for US politics, and keywords for crisis", async () => {
    const f = mockFetch(await load("guardian-politics-uk.json"));
    const p = createGuardianProvider({ apiKey: KEY });
    await p.fetch(query({ fetch: f }));
    expect(urlOf(f).searchParams.get("section")).toBe("us-news");
    expect(urlOf(f).searchParams.get("q")).toContain("election OR");
    const g = mockFetch(await load("guardian-politics-uk.json"));
    await p.fetch(query({ country: "AU", category: "crisis", fetch: g }));
    expect(urlOf(g).searchParams.get("production-office")).toBe("aus");
    expect(urlOf(g).searchParams.has("section")).toBe(false);
    expect(urlOf(g).searchParams.get("q")).toContain("earthquake OR flood");
  });

  it("throws on non-2xx without the key", async () => {
    const f = mockFetch({ message: "Unauthorized" }, 401);
    await expectKeylessError(
      createGuardianProvider({ apiKey: KEY }).fetch(query({ fetch: f })),
      401,
    );
  });
});

describe("NYT Top Stories", () => {
  it("parses stories and skips empty title or url", async () => {
    const articles = parseNyt(await load("nyt-topstories-us.json"));
    expect(articles.map((a) => a.title)).toEqual([
      "Flash Floods Sweep Through Central Texas Towns",
      "A Small Town Library Turns 100",
      "Police Say Mall Gunman Acted Alone",
    ]);
    expect(articles[0]?.seenAt.toISOString()).toBe("2026-11-10T14:12:03.000Z");
    expect(articles[0]?.domain).toBe("nytimes.com");
  });

  it("supports only the US", () => {
    const p = createNytProvider({ apiKey: KEY });
    expect(p.supports("us")).toBe(true);
    expect(p.supports("GB")).toBe(false);
  });

  it("reads the politics section", async () => {
    const f = mockFetch(await load("nyt-topstories-us.json"));
    await createNytProvider({ apiKey: KEY }).fetch(query({ fetch: f }));
    const url = urlOf(f);
    expect(`${url.origin}${url.pathname}`).toBe(`${NYT_TOP_STORIES_URL}/politics.json`);
    expect(url.searchParams.get("api-key")).toBe(KEY);
  });

  it("keeps only crisis stories from the us section", async () => {
    const f = mockFetch(await load("nyt-topstories-us.json"));
    const out = await createNytProvider({ apiKey: KEY }).fetch(
      query({ category: "crisis", fetch: f }),
    );
    expect(urlOf(f).pathname).toMatch(/\/us\.json$/);
    expect(out.map((a) => a.title)).toEqual([
      "Flash Floods Sweep Through Central Texas Towns",
      "Police Say Mall Gunman Acted Alone",
    ]);
  });

  it("throws on non-2xx without the key", async () => {
    const f = mockFetch({ fault: { faultstring: "Invalid ApiKey" } }, 401);
    await expectKeylessError(createNytProvider({ apiKey: KEY }).fetch(query({ fetch: f })), 401);
  });
});

describe("NewsData.io", () => {
  it("parses results, UTC dates and domains, dropping invalid ones", async () => {
    const articles = parseNewsData(await load("newsdata-latest.json"));
    expect(articles).toHaveLength(3);
    expect(articles[0]).toEqual({
      url: "https://www.reuters.com/world/us/senate-passes-stopgap-funding-2026-11-10/",
      title: "Senate passes stopgap funding bill hours before deadline",
      domain: "reuters.com",
      language: "English",
      seenAt: new Date("2026-11-10T21:14:03Z"),
    });
    // No source_url: domain from the link.
    expect(articles[1]?.domain).toBe("univision.com");
    expect(articles[1]?.language).toBe("Spanish");
  });

  it("keeps q within 100 characters", () => {
    const words = Array.from({ length: 20 }, (_, i) => `keyword${i}`);
    const q = newsDataQuery(words);
    expect(q.length).toBeLessThanOrEqual(100);
    expect(q.startsWith("keyword0 OR keyword1")).toBe(true);
  });

  it("sends country, languages, q and size", async () => {
    const f = mockFetch(await load("newsdata-latest.json"));
    const p = createNewsDataProvider({ apiKey: KEY });
    expect(p.supports("NG")).toBe(true);
    await p.fetch(query({ languages: ["en", "es"], max: 25, fetch: f }));
    const url = urlOf(f);
    expect(`${url.origin}${url.pathname}`).toBe(NEWSDATA_URL);
    expect(url.searchParams.get("country")).toBe("us");
    expect(url.searchParams.get("language")).toBe("en,es");
    expect(url.searchParams.get("size")).toBe("10");
    expect(url.searchParams.get("q")).toContain("election OR protest");
    expect(url.searchParams.get("q")?.length).toBeLessThanOrEqual(100);
  });

  it("throws NewsData's message, not the key", async () => {
    const f = mockFetch(
      { status: "error", results: { message: "API key invalid", code: "Unauthorized" } },
      401,
    );
    const p = createNewsDataProvider({ apiKey: KEY }).fetch(query({ fetch: f }));
    await expectKeylessError(p, 401);
    await expect(
      createNewsDataProvider({ apiKey: KEY }).fetch(
        query({
          fetch: mockFetch({ status: "error", results: { message: "API key invalid" } }, 401),
        }),
      ),
    ).rejects.toThrow(/API key invalid/);
  });
});

describe("GNews", () => {
  it("parses articles and drops invalid ones", async () => {
    const articles = parseGnews(await load("gnews-top-headlines.json"), "en");
    expect(articles).toHaveLength(3);
    expect(articles[0]).toMatchObject({
      title: "Tinubu signs 2027 budget into law",
      domain: "punchng.com",
      language: "English",
    });
    expect(articles[1]?.domain).toBe("premiumtimesng.com");
  });

  it("asks top-headlines for politics", async () => {
    const f = mockFetch(await load("gnews-top-headlines.json"));
    const p = createGnewsProvider({ apiKey: KEY });
    expect(p.supports("NG")).toBe(true);
    const out = await p.fetch(query({ country: "NG", countryName: "Nigeria", max: 2, fetch: f }));
    expect(out).toHaveLength(2);
    const url = urlOf(f);
    expect(`${url.origin}${url.pathname}`).toBe(GNEWS_TOP_HEADLINES_URL);
    expect(url.searchParams.get("category")).toBe("nation");
    expect(url.searchParams.get("country")).toBe("ng");
    expect(url.searchParams.get("lang")).toBe("en");
    expect(url.searchParams.get("max")).toBe("2");
  });

  it("searches crisis keywords in the first language", async () => {
    const f = mockFetch(await load("gnews-top-headlines.json"));
    await createGnewsProvider({ apiKey: KEY }).fetch(
      query({ country: "DE", languages: ["de"], category: "crisis", fetch: f }),
    );
    const url = urlOf(f);
    expect(`${url.origin}${url.pathname}`).toBe(GNEWS_SEARCH_URL);
    expect(url.searchParams.get("q")).toContain("Erdbeben OR Hochwasser");
    expect(url.searchParams.get("lang")).toBe("de");
  });

  it("throws on errors without the key", async () => {
    const f = mockFetch({ errors: ["You did not provide an API key."] }, 401);
    await expectKeylessError(createGnewsProvider({ apiKey: KEY }).fetch(query({ fetch: f })), 401);
  });
});

describe("Event Registry", () => {
  it("parses articles and drops invalid ones", async () => {
    const articles = parseEventRegistry(await load("event-registry-articles.json"));
    expect(articles).toHaveLength(3);
    expect(articles[0]).toEqual({
      url: "https://www.cbc.ca/news/canada/british-columbia/bc-wildfire-evacuation-1.7400001",
      title: "Wildfire forces evacuation of two B.C. communities",
      domain: "cbc.ca",
      language: "English",
      seenAt: new Date("2026-11-10T20:05:00Z"),
    });
    expect(articles[1]?.language).toBe("French");
    // No source uri: domain from the URL.
    expect(articles[2]?.domain).toBe("theglobeandmail.com");
  });

  it("posts a crisis keyword search for the country", async () => {
    const f = mockFetch(await load("event-registry-articles.json"));
    const p = createEventRegistryProvider({ apiKey: KEY });
    expect(p.supports("CA")).toBe(true);
    await p.fetch(
      query({
        country: "CA",
        countryName: "Canada",
        languages: ["en", "fr", "xx"],
        category: "crisis",
        fetch: f,
      }),
    );
    const [url, init] = f.mock.calls[0] ?? [];
    expect(String(url)).toBe(EVENT_REGISTRY_ARTICLES_URL);
    expect(init?.method).toBe("POST");
    const sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      apiKey: KEY,
      action: "getArticles",
      keywordOper: "or",
      sourceLocationUri: "http://en.wikipedia.org/wiki/Canada",
      lang: ["eng", "fra"],
      articlesSortBy: "date",
      articlesCount: 10,
      resultType: "articles",
    });
    expect(sent.keyword).toEqual(expect.arrayContaining(["earthquake", "séisme"]));
    expect(sent.dateStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sent.categoryUri).toBeUndefined();
  });

  it("uses the politics category instead of keywords", async () => {
    const f = mockFetch(await load("event-registry-articles.json"));
    await createEventRegistryProvider({ apiKey: KEY }).fetch(
      query({ countryName: "United Kingdom", fetch: f }),
    );
    const sent = JSON.parse(String(f.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(sent.categoryUri).toBe("dmoz/Society/Politics");
    expect(sent.keyword).toBeUndefined();
    expect(sent.sourceLocationUri).toBe("http://en.wikipedia.org/wiki/United_Kingdom");
  });

  it("throws on error bodies and non-2xx without the key", async () => {
    const p = createEventRegistryProvider({ apiKey: KEY });
    await expectKeylessError(p.fetch(query({ fetch: mockFetch({}, 503) })), 503);
    await expect(
      p.fetch(query({ fetch: mockFetch({ error: "Invalid API key" }) })),
    ).rejects.toThrow(/Invalid API key/);
  });
});

describe("YouTube trending", () => {
  it("parses videos, views and thumbnails, dropping invalid ones", async () => {
    const videos = parseYouTubeTrending(await load("youtube-most-popular.json"));
    expect(videos).toHaveLength(3);
    expect(videos[0]).toEqual({
      videoId: "dQw4w9WgXcQ",
      title: "Official Trailer — Season 3",
      channel: "Studio Channel",
      views: 4821933,
      publishedAt: new Date("2026-11-09T17:00:06Z"),
      thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    });
    expect(videos[1]).toMatchObject({
      views: null,
      thumbnail: expect.stringContaining("default.jpg"),
    });
    expect(videos[2]?.thumbnail).toBeNull();
  });

  it("asks for the region's most popular videos", async () => {
    const f = mockFetch(await load("youtube-most-popular.json"));
    const out = await fetchYouTubeTrending("gb", { apiKey: KEY, max: 2, fetch: f });
    expect(out).toHaveLength(2);
    const url = urlOf(f);
    expect(`${url.origin}${url.pathname}`).toBe(YOUTUBE_VIDEOS_URL);
    expect(url.searchParams.get("chart")).toBe("mostPopular");
    expect(url.searchParams.get("part")).toBe("snippet,statistics");
    expect(url.searchParams.get("regionCode")).toBe("GB");
    expect(url.searchParams.get("maxResults")).toBe("2");
  });

  it("throws Google's message, never the key", async () => {
    const f = mockFetch(
      { error: { code: 403, message: `The request cannot be completed. key=${KEY}` } },
      403,
    );
    const err: unknown = await fetchYouTubeTrending("US", { apiKey: KEY, fetch: f }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(YouTubeTrendingError);
    expect(err).toMatchObject({ status: 403 });
    expect((err as Error).message).toContain("cannot be completed");
    expect((err as Error).message).not.toContain(KEY);
  });

  it("rejects a body that isn't a video list", () => {
    expect(() => parseYouTubeTrending({ nope: true })).toThrow(YouTubeTrendingError);
  });
});
