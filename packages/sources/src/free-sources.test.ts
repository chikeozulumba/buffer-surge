import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { GOOGLE_NEWS_RSS_URL, googleNewsProvider, parseGoogleNewsRss } from "./google-news-rss.ts";
import { NewsSourceError } from "./news.ts";
import {
  BLUESKY_TRENDING_URL,
  fetchBlueskyTrending,
  fetchHackerNewsTop,
  fetchMastodonTrends,
  fetchWikipediaTop,
  parseBlueskyTrending,
  parseMastodonTrends,
  parseWikipediaTop,
  SOURCES_USER_AGENT,
  SocialTrendsError,
} from "./social-trends.ts";

// Recorded from the live, keyless endpoints on 2026-11-11 (trimmed).
const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const json = async (name: string) => JSON.parse(await fixture(name)) as unknown;
const urlOf = (f: ReturnType<typeof vi.fn<typeof fetch>>, i = 0) =>
  new URL(String(f.mock.calls[i]?.[0]));

describe("Google News RSS", () => {
  it("reads headlines, strips the publisher suffix and drops items without a link", async () => {
    const items = parseGoogleNewsRss(await fixture("google-news-us-politics.xml"));
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({
      title: expect.stringContaining("Alaska election"),
      domain: expect.not.stringContaining("www."),
      language: "English",
    });
    expect(items[0]?.title).not.toMatch(/ - Alaska Beacon$/);
    expect(
      items.every((i) => i.url.startsWith("https://") && !Number.isNaN(i.seenAt.getTime())),
    ).toBe(true);
  });

  it("searches the country's edition, in its language, for the category's words", async () => {
    const f = vi.fn<typeof fetch>(
      async () => new Response(await fixture("google-news-us-politics.xml")),
    );
    const items = await googleNewsProvider.fetch({
      country: "DE",
      countryName: "Germany",
      languages: ["en", "de"],
      category: "crisis",
      max: 3,
      fetch: f,
    });
    expect(items).toHaveLength(3);
    const url = urlOf(f);
    expect(url.origin + url.pathname).toBe(GOOGLE_NEWS_RSS_URL);
    expect(url.searchParams.get("ceid")).toBe("DE:de");
    expect(url.searchParams.get("hl")).toBe("de-DE");
    expect(url.searchParams.get("q")).toMatch(/^Erdbeben OR .* when:2d$/);
    expect(url.searchParams.get("ceid")).not.toBeNull();
  });

  it("covers listed editions only, and reports failures", async () => {
    expect(googleNewsProvider.supports("ng")).toBe(true);
    expect(googleNewsProvider.supports("KP")).toBe(false);
    const f = vi.fn<typeof fetch>(async () => new Response("busy", { status: 503 }));
    await expect(
      googleNewsProvider.fetch({
        country: "US",
        countryName: "United States",
        languages: ["en"],
        category: "politics",
        max: 5,
        fetch: f,
      }),
    ).rejects.toBeInstanceOf(NewsSourceError);
    expect(() => parseGoogleNewsRss("<html>blocked</html>")).toThrow(NewsSourceError);
  });
});

describe("Wikipedia most-read", () => {
  it("keeps articles in the country's languages, without front pages or other namespaces", async () => {
    const items = parseWikipediaTop(await json("wikipedia-top-us.json"), ["en", "es"]);
    expect(items.map((i) => i.title)).toEqual([
      "Jensen Huang",
      "Russell Brand",
      "Carson Wentz",
      "SS Edmund Fitzgerald",
      "Kirk Cousins",
      "Thomas Massie",
    ]);
    expect(items[0]).toMatchObject({
      project: "en.wikipedia",
      views: 224000,
      url: "https://en.wikipedia.org/wiki/Jensen_Huang",
    });
    // Without languages, every project's articles count (front pages still dropped).
    expect(
      parseWikipediaTop(await json("wikipedia-top-us.json")).some(
        (i) => i.title === "メインページ",
      ),
    ).toBe(false);
  });

  it("asks for yesterday, falls back a day when it isn't published yet, and identifies itself", async () => {
    const body = await fixture("wikipedia-top-us.json");
    const f = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("2026/11/10") ? new Response("", { status: 404 }) : new Response(body),
    );
    const r = await fetchWikipediaTop("us", {
      now: new Date("2026-11-11T05:00:00Z"),
      max: 2,
      fetch: f,
    });
    expect(r.day).toBe("2026-11-09");
    expect(r.items).toHaveLength(2);
    expect(urlOf(f, 0).pathname).toMatch(/top-per-country\/US\/all-access\/2026\/11\/10$/);
    expect(new Headers(f.mock.calls[0]?.[1]?.headers).get("user-agent")).toBe(SOURCES_USER_AGENT);
    expect(() => parseWikipediaTop({ items: [] })).toThrow(SocialTrendsError);
  });
});

describe("Mastodon trending hashtags", () => {
  it("reads today's uses, dropping malformed tags", async () => {
    const body = (await json("mastodon-trends-tags.json")) as unknown[];
    const items = parseMastodonTrends([...body, { name: "broken" }]);
    expect(items).toHaveLength(body.length);
    expect(items[0]).toMatchObject({ name: "MeerMittwoch", uses: 91, accounts: 86 });
  });

  it("asks the given server", async () => {
    const f = vi.fn<typeof fetch>(async () =>
      Response.json(await json("mastodon-trends-tags.json")),
    );
    expect(await fetchMastodonTrends("aus.social", { max: 3, fetch: f })).toHaveLength(3);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://aus.social/api/v1/trends/tags?limit=3");
    expect(() => parseMastodonTrends({ error: "nope" })).toThrow(SocialTrendsError);
  });
});

describe("Bluesky trending topics", () => {
  it("reads topics with links to their feeds", async () => {
    const items = parseBlueskyTrending(await json("bluesky-trending.json"));
    expect(items).toHaveLength(10);
    expect(items[0]?.url).toMatch(/^https:\/\/bsky\.app\/profile\//);
    const f = vi.fn<typeof fetch>(async () => Response.json(await json("bluesky-trending.json")));
    expect(await fetchBlueskyTrending({ max: 4, fetch: f })).toHaveLength(4);
    expect(urlOf(f).origin + urlOf(f).pathname).toBe(BLUESKY_TRENDING_URL);
  });
});

describe("Hacker News", () => {
  it("reads the top stories and skips jobs", async () => {
    const { topstories, items } = (await json("hackernews-top.json")) as {
      topstories: number[];
      items: { id: number }[];
    };
    const f = vi.fn<typeof fetch>(async (url) => {
      const u = String(url);
      if (u.endsWith("/topstories.json")) return Response.json(topstories);
      const id = Number(u.match(/item\/(\d+)\.json$/)?.[1]);
      return Response.json(items.find((i) => i.id === id) ?? null);
    });
    const stories = await fetchHackerNewsTop({ max: 10, fetch: f });
    expect(stories.map((s) => s.title)).toEqual([
      "AWS Finally Built Its Own AWS Emulator",
      "A false smoke alarm almost drowned Jane Street's only NYC datacenter",
      "Tim Peters has died",
    ]);
    expect(stories[2]?.points).toBe(260);
  });
});
