import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  AudienceError,
  INSTAGRAM_PERMISSIONS,
  instagramAudience,
  instagramAuthorizeUrl,
  instagramExchangeCode,
  instagramProfile,
  META_DIALOG_URL,
  META_GRAPH,
  parseSignedRequest,
  toShares,
  YOUTUBE_CHANNELS_URL,
  YOUTUBE_SCOPES,
  youtubeAudience,
  youtubeAuthorizeUrl,
  youtubeProfile,
  youtubeRefresh,
} from "./audience.ts";
import { fetchNews, GDELT_URL, type GdeltError, gdeltCountry, parseGdelt } from "./gdelt.ts";
import {
  fetchTrendingNow,
  parseTrendingNowRss,
  TRENDING_NOW_RSS_URL,
  TrendsFeedError,
} from "./google-trends-rss.ts";
import { fetchHolidays, NAGER_URL, parseHolidays } from "./holidays.ts";
import {
  createDataForSeoVendor,
  createFakeTrendVendor,
  createTrendVendor,
  DATAFORSEO_TRENDS_URL,
  dataForSeoRange,
  normalizeTerm,
  parseDataForSeo,
  TrendVendorError,
} from "./trend-vendor.ts";
import { fetchXTrends, parseXTrends, X_TRENDS_URL, XTrendsError } from "./x-trends.ts";

// Recorded from the live feed (geo=US) on 2026-11-03.
const fixture = () => readFile(new URL("./fixtures/trending-now-us.xml", import.meta.url), "utf8");

const doc = (items: string) =>
  `<?xml version="1.0"?><rss xmlns:ht="https://trends.google.com/trending/rss" version="2.0"><channel><title>Daily Search Trends</title>${items}</channel></rss>`;

describe("parseTrendingNowRss", () => {
  it("parses the recorded feed", async () => {
    const items = parseTrendingNowRss(await fixture());
    expect(items).toHaveLength(10);
    expect(items[0]).toMatchObject({
      title: "supreme court",
      approxTraffic: 500,
      pictureSource: "CNN",
    });
    expect(items[0]?.startedAt.toISOString()).toBe("2026-11-03T22:50:00.000Z");
    expect(items[0]?.news.length).toBeGreaterThan(0);
    expect(items[0]?.news[0]).toMatchObject({ source: "CNN" });
    expect(items[0]?.news[0]?.url).toMatch(/^https:\/\/www\.cnn\.com\//);
    // The channel's own <title> isn't an item.
    expect(items.map((i) => i.title)).not.toContain("Daily Search Trends");
    expect(items.every((i) => i.approxTraffic !== null && i.approxTraffic >= 200)).toBe(true);
  });

  it("decodes entities and CDATA, and reads thousands separators", () => {
    const [item] = parseTrendingNowRss(
      doc(`<item>
        <title>Tom &amp; Jerry &#8211; caf&#xE9;</title>
        <ht:approx_traffic>2,000+</ht:approx_traffic>
        <pubDate>Tue, 3 Nov 2026 10:00:00 +0000</pubDate>
        <ht:news_item>
          <ht:news_item_title><![CDATA[Fans <3 the reboot]]></ht:news_item_title>
          <ht:news_item_url>https://example.com/a?x=1&amp;y=2</ht:news_item_url>
          <ht:news_item_source/>
        </ht:news_item>
      </item>`),
    );
    expect(item).toMatchObject({
      title: "Tom & Jerry – café",
      approxTraffic: 2000,
      picture: null,
      news: [{ title: "Fans <3 the reboot", url: "https://example.com/a?x=1&y=2", source: null }],
    });
  });

  it("drops items it can't read instead of failing the whole feed", () => {
    const items = parseTrendingNowRss(
      doc(`<item><title></title><pubDate>Tue, 3 Nov 2026 10:00:00 +0000</pubDate></item>
           <item><title>no date</title></item>
           <item><title>ok</title><pubDate>Tue, 3 Nov 2026 10:00:00 +0000</pubDate></item>`),
    );
    expect(items.map((i) => i.title)).toEqual(["ok"]);
  });

  it("rejects documents that aren't the feed", () => {
    expect(() => parseTrendingNowRss("<html><body>Sign in</body></html>")).toThrow(TrendsFeedError);
  });
});

describe("fetchTrendingNow", () => {
  it("requests the RSS feed for the country", async () => {
    const xml = await fixture();
    const f = vi.fn(async (_url: string | URL | Request) => new Response(xml));
    await fetchTrendingNow("gb", { fetch: f });
    expect(f.mock.calls[0]?.[0]).toBe(`${TRENDING_NOW_RSS_URL}?geo=GB`);
  });

  it("surfaces HTTP errors", async () => {
    const f = vi.fn(async () => new Response("slow down", { status: 429 }));
    await expect(fetchTrendingNow("US", { fetch: f })).rejects.toMatchObject({ status: 429 });
  });
});

describe("fake trend vendor", () => {
  const now = () => new Date("2026-11-03T12:34:00Z");
  const vendor = createFakeTrendVendor({ now });

  it("returns repeatable hourly sample data scaled to 0–100", async () => {
    const a = await vendor.keywordInterest("Supreme Court", "us", { hours: 48 });
    const b = await vendor.keywordInterest(" supreme   court ", "US", { hours: 48 });
    expect(a.points.map((p) => p.value)).toEqual(b.points.map((p) => p.value));
    expect(a).toMatchObject({ country: "US", vendor: "fake", sample: true });
    expect(a.points).toHaveLength(48);
    expect(Math.max(...a.points.map((p) => p.value))).toBe(100);
    expect(a.points.at(-1)?.ts.toISOString()).toBe("2026-11-03T12:00:00.000Z");
    expect(a.points[1]?.ts.getTime()).toBe((a.points[0]?.ts.getTime() ?? 0) + 3_600_000);
  });

  it("differs by term and country", async () => {
    const us = await vendor.keywordInterest("ken burns", "US", { hours: 24 });
    const gb = await vendor.keywordInterest("ken burns", "GB", { hours: 24 });
    expect(us.points.map((p) => p.value)).not.toEqual(gb.points.map((p) => p.value));
  });

  it("normalizes terms", () => {
    expect(normalizeTerm("  Green  Bay\tPackers ")).toBe("green bay packers");
  });
});

describe("X trends", () => {
  // Shaped from X's API reference (no live key in tests); one entry is invalid on purpose.
  const body = async () =>
    JSON.parse(await readFile(new URL("./fixtures/x-trends-ng.json", import.meta.url), "utf8"));

  it("parses trends, keeping post counts and dropping invalid entries", async () => {
    expect(parseXTrends(await body())).toEqual([
      { name: "#AutumnKnitwear", postCount: 18200 },
      { name: "Super Eagles", postCount: 96400 },
      { name: "Lagos traffic", postCount: null },
      { name: "Fuel price", postCount: 41250 },
    ]);
  });

  it("calls the WOEID endpoint with the bearer token and asks for both fields", async () => {
    const f = vi.fn(async () => Response.json(await body()));
    const trends = await fetchXTrends(23424908, { bearerToken: "tok", max: 80, fetch: f });
    expect(trends).toHaveLength(4);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `${X_TRENDS_URL}/23424908?max_trends=50&trend.fields=trend_name%2Ctweet_count`,
    );
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer tok");
  });

  it("reports errors without the token", async () => {
    const f = vi.fn(async () => Response.json({ title: "Unauthorized" }, { status: 401 }));
    const err = await fetchXTrends(1, { bearerToken: "secret-token", fetch: f }).catch((e) => e);
    expect(err).toBeInstanceOf(XTrendsError);
    expect(err.message).toBe("X trends responded 401: Unauthorized");
    expect(err.message).not.toContain("secret-token");
  });
});

describe("public holidays (Nager.Date)", () => {
  // Recorded from the live API (Nigeria, 2026) on 2026-11-09.
  const body = async () =>
    JSON.parse(await readFile(new URL("./fixtures/nager-ng-2026.json", import.meta.url), "utf8"));

  it("parses the recorded year", async () => {
    const days = parseHolidays(await body());
    expect(days).toHaveLength(10);
    expect(days[0]).toEqual({
      date: "2026-01-01",
      name: "New Year's Day",
      localName: "New Year's Day",
      national: true,
      types: ["Public"],
    });
  });

  it("treats countries Nager.Date doesn't cover as having none listed", async () => {
    const f = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
    expect(await fetchHolidays("zz", 2026, { fetch: f })).toEqual([]);
    expect(f.mock.calls[0]?.[0]).toBe(`${NAGER_URL}/2026/ZZ`);
  });
});

describe("news (GDELT)", () => {
  // Recorded from the live API (Nigeria, politics themes) on 2026-11-09.
  const text = () =>
    readFile(new URL("./fixtures/gdelt-ng-politics.json", import.meta.url), "utf8");

  it("parses the recorded article list", async () => {
    const articles = parseGdelt(await text());
    expect(articles.length).toBeGreaterThan(3);
    expect(
      articles.every(
        (a) => a.title && a.url.startsWith("http") && !Number.isNaN(a.seenAt.getTime()),
      ),
    ).toBe(true);
  });

  it("reports GDELT's plain-text rate-limit notice as retryable", () => {
    const err = (() => {
      try {
        parseGdelt("Please limit requests to one every 5 seconds or contact …");
      } catch (e) {
        return e as GdeltError;
      }
    })();
    expect(err?.rateLimited).toBe(true);
  });

  it("asks for the country's media, the category's themes and the languages", async () => {
    const f = vi.fn<typeof fetch>(async () => new Response(await text()));
    await fetchNews("United Kingdom", "crisis", { languages: ["English"], fetch: f });
    const url = new URL(String(f.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe(GDELT_URL);
    expect(url.searchParams.get("query")).toBe(
      // One language goes bare: GDELT rejects parentheses that aren't around ORs.
      "sourcecountry:unitedkingdom (theme:NATURAL_DISASTER OR theme:TERROR OR theme:ARMEDCONFLICT OR theme:KILL OR theme:MANMADE_DISASTER) sourcelang:english",
    );
    expect(url.searchParams.get("timespan")).toBe("48h");
    expect(gdeltCountry("Côte d’Ivoire")).toBe("cotedivoire");
  });

  it("ORs several languages in parentheses, and leaves languages out when there are none", async () => {
    const query = async (languages: string[]) => {
      const f = vi.fn<typeof fetch>(async () => new Response(await text()));
      await fetchNews("Canada", "politics", { languages, fetch: f });
      return new URL(String(f.mock.calls[0]?.[0])).searchParams.get("query") ?? "";
    };
    expect(await query(["English", "French"])).toMatch(
      / \(sourcelang:english OR sourcelang:french\)$/,
    );
    expect(await query([])).toMatch(/GENERAL_GOVERNMENT\)$/);
  });

  it("says what GDELT objected to when it answers with a notice", () => {
    expect(() => parseGdelt("Parentheses may only be used around OR'd statements.")).toThrow(
      /non-JSON response: Parentheses may only/,
    );
  });
});

describe("DataForSEO vendor", () => {
  // Shaped from DataForSEO's API reference (no live key in tests).
  const body = async () =>
    JSON.parse(
      await readFile(new URL("./fixtures/dataforseo-trends-explore.json", import.meta.url), "utf8"),
    );

  it("reads interest over time, leaving out missing points", async () => {
    const points = parseDataForSeo(await body());
    expect(points.map((p) => p.value)).toEqual([40, 55, 70, 100, 85]);
    expect(points[0]?.ts.toISOString()).toBe("2026-11-09T08:00:00.000Z");
  });

  it("posts one task with the country's name, basic auth and a fitting range", async () => {
    const f = vi.fn<typeof fetch>(async () => Response.json(await body()));
    const vendor = createDataForSeoVendor({ login: "me@example.com", password: "pw", fetch: f });
    const r = await vendor.keywordInterest('autumn "knitwear" (new)', "ng", { hours: 168 });
    expect(r).toMatchObject({ vendor: "dataforseo", sample: false, country: "NG" });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(DATAFORSEO_TRENDS_URL);
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Basic ${Buffer.from("me@example.com:pw").toString("base64")}`,
    );
    expect(JSON.parse(String(init.body))).toEqual([
      {
        keywords: ["autumn knitwear new"],
        location_name: "Nigeria",
        time_range: "past_7_days",
        item_types: ["google_trends_graph"],
      },
    ]);
    expect(dataForSeoRange(3)).toBe("past_4_hours");
    expect(dataForSeoRange(24 * 30)).toBe("past_30_days");
  });

  it("raises DataForSEO's own errors, and falls back to the fake without a login", async () => {
    expect(() =>
      parseDataForSeo({ status_code: 40100, status_message: "You are not authorized.", tasks: [] }),
    ).toThrow("DataForSEO: You are not authorized.");
    const task = { status_code: 40501, status_message: "Invalid Field: 'keywords'.", result: null };
    expect(() =>
      parseDataForSeo({ status_code: 20000, status_message: "Ok.", tasks: [task] }),
    ).toThrow(TrendVendorError);
    expect(createTrendVendor({}).name).toBe("fake");
    expect(createTrendVendor({ dataForSeo: { login: "a", password: "b" } }).name).toBe(
      "dataforseo",
    );
  });
});

describe("audience insights", () => {
  // Shaped from Meta's and Google's API references (no live grants in tests).
  const load = async (name: string) =>
    JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
  const app = { clientId: "cid", clientSecret: "secret" };

  it("builds authorize URLs: Unified Login by configuration, YouTube read-only", () => {
    const ig = new URL(
      instagramAuthorizeUrl({ ...app, configId: "cfg-1" }, "https://app.example/cb", "st8"),
    );
    expect(ig.origin + ig.pathname).toBe(META_DIALOG_URL);
    expect(Object.fromEntries(ig.searchParams)).toEqual({
      client_id: "cid",
      config_id: "cfg-1",
      redirect_uri: "https://app.example/cb",
      response_type: "code",
      state: "st8",
    });
    const yt = new URL(youtubeAuthorizeUrl(app, "https://app.example/cb", "st8"));
    expect(yt.searchParams.get("scope")).toBe(YOUTUBE_SCOPES.join(" "));
    expect(yt.searchParams.get("access_type")).toBe("offline");
    // Read-only permissions only.
    for (const s of [...INSTAGRAM_PERMISSIONS, ...YOUTUBE_SCOPES]) {
      expect(s).toMatch(/basic|insights|readonly/);
    }
  });

  it("reads Instagram followers by country, age and gender as shares", async () => {
    const fx = await load("instagram-follower-demographics.json");
    const seen: string[] = [];
    const f = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      seen.push(url.searchParams.get("breakdown") ?? "");
      return Response.json(fx[url.searchParams.get("breakdown") ?? ""]);
    });
    const a = await instagramAudience("17841400000000000", "tok", { fetch: f });
    expect(seen).toEqual(["country", "age", "gender"]);
    expect(a.basis).toBe("followers");
    expect(a.countries[0]).toEqual({ key: "GB", share: 0.62 });
    expect(a.countries.find((c) => c.key === "NG")?.share).toBe(0.18);
    expect(a.ages[0]).toEqual({ key: "25-34", share: 0.48 });
    expect(a.genders).toEqual([
      { key: "female", share: 0.64 },
      { key: "male", share: 0.33 },
      { key: "unknown", share: 0.03 },
    ]);
  });

  it("exchanges a Unified Login code for a business token, reading its expiry", async () => {
    const urls: URL[] = [];
    const f = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      urls.push(url);
      return url.pathname.endsWith("/oauth/access_token")
        ? Response.json({ access_token: "bisu", token_type: "bearer" })
        : Response.json({ data: { is_valid: true, expires_at: 0 } });
    });
    const meta = { ...app, configId: "cfg-1" };
    const t = await instagramExchangeCode(meta, "https://app.example/cb", "c0de", { fetch: f });
    expect(t).toEqual({ accessToken: "bisu", refreshToken: null, expiresAt: null });
    expect(urls[0]?.origin).toBe(META_GRAPH);
    expect(urls[0]?.searchParams.get("code")).toBe("c0de");
    expect(urls[0]?.searchParams.get("redirect_uri")).toBe("https://app.example/cb");
    expect(urls[1]?.searchParams.get("access_token")).toBe("cid|secret");
    // A token the debugger says expires keeps that date.
    const g = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("debug_token")
        ? Response.json({ data: { expires_at: 1799999999 } })
        : Response.json({ access_token: "bisu" }),
    );
    const u = await instagramExchangeCode(meta, "https://app.example/cb", "c", { fetch: g });
    expect(u.expiresAt?.getTime()).toBe(1799999999 * 1000);
  });

  it("finds the shared Instagram account and the token's own id", async () => {
    const f = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/me"))
        return Response.json({ id: "122-app-scoped", client_business_id: "9001" });
      return Response.json({
        data: [
          { id: "17841400000000000", username: "studio" },
          { id: "17841400000000001", username: "studio.shop" },
        ],
      });
    });
    expect(await instagramProfile("bisu", { fetch: f })).toEqual({
      id: "17841400000000000",
      name: "@studio",
      followers: null,
      scopedUserId: "122-app-scoped",
      accountsShared: 2,
    });
    const none = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("assigned_instagram_accounts")
        ? Response.json({ data: [] })
        : Response.json({ id: "1" }),
    );
    await expect(instagramProfile("bisu", { fetch: none })).rejects.toThrow(
      /No Instagram professional account/,
    );
  });

  it("falls back to the token's granted accounts, then Pages, and says what it saw", async () => {
    const app = { clientId: "meta-app", clientSecret: "meta-secret" };
    const graphFake =
      (routes: Record<string, unknown>) =>
      async (input: string | URL | Request): Promise<Response> => {
        const path = new URL(String(input)).pathname.split("/").slice(2).join("/");
        return path in routes ? Response.json(routes[path]) : new Response("{}", { status: 400 });
      };
    // A user token: nothing assigned, but the grant names the account.
    const granted = graphFake({
      me: { id: "122" },
      "me/assigned_instagram_accounts": { data: [] },
      debug_token: {
        data: {
          type: "USER",
          scopes: ["instagram_basic", "instagram_manage_insights"],
          granular_scopes: [
            { scope: "instagram_basic", target_ids: ["17841400000000009"] },
            { scope: "instagram_manage_insights", target_ids: ["17841400000000009"] },
          ],
        },
      },
      "17841400000000009": { id: "17841400000000009", username: "studio" },
    });
    expect(await instagramProfile("tok", { fetch: granted, app })).toMatchObject({
      id: "17841400000000009",
      name: "@studio",
      accountsShared: 1,
    });
    // No grant targets: the Pages the user manages.
    const pages = graphFake({
      me: { id: "122" },
      debug_token: { data: { type: "USER", scopes: ["instagram_basic"] } },
      "me/accounts": {
        data: [{}, { instagram_business_account: { id: "17841400000000007", username: "shop" } }],
      },
    });
    expect(await instagramProfile("tok", { fetch: pages, app })).toMatchObject({
      id: "17841400000000007",
      name: "@shop",
    });
    // Nothing anywhere: the error says what Forecast saw, without ids.
    const nothing = graphFake({
      me: { id: "122", client_business_id: "9001" },
      "me/assigned_instagram_accounts": { data: [] },
      debug_token: { data: { type: "SYSTEM_USER", scopes: ["instagram_basic"] } },
      "me/accounts": { data: [] },
    });
    const err = await instagramProfile("tok", { fetch: nothing, app }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AudienceError);
    expect((err as AudienceError).detail).toBe(
      "token type SYSTEM_USER, scopes instagram_basic, granted instagram ids 0, assigned 0, pages 0, business yes",
    );
  });

  it("reads YouTube views by country and viewers by age and gender", async () => {
    const fx = await load("youtube-analytics.json");
    const f = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.href.startsWith(YOUTUBE_CHANNELS_URL)) return Response.json(fx.channels);
      return Response.json(
        url.searchParams.get("dimensions") === "country" ? fx.countries : fx.demographics,
      );
    });
    const now = () => new Date("2026-11-09T00:00:00Z");
    expect(await youtubeProfile("tok", { fetch: f })).toEqual({
      id: "UC_fixture_channel",
      name: "Smoke Studio",
      followers: 12400,
    });
    const a = await youtubeAudience("tok", { fetch: f, now });
    expect(a.basis).toBe("views");
    expect(a.countries.map((c) => c.key)).toEqual(["US", "GB", "NG", "IN"]);
    expect(a.countries.find((c) => c.key === "NG")?.share).toBe(0.15);
    expect(a.ages[0]).toEqual({ key: "25-34", share: 0.45 });
    expect(a.genders[0]).toEqual({ key: "male", share: 0.58 });
    const report = new URL(String(f.mock.calls.at(-1)?.[0]));
    expect(report.searchParams.get("ids")).toBe("channel==MINE");
    expect(report.searchParams.get("startDate")).toBe("2026-08-11");
  });

  it("flags revoked grants as needing a reconnect", async () => {
    const f = vi.fn<typeof fetch>(async () =>
      Response.json(
        { error: "invalid_grant", error_description: "Token has been revoked." },
        { status: 400 },
      ),
    );
    const err = await youtubeRefresh(app, "rt", { fetch: f }).catch((e) => e as AudienceError);
    expect(err).toBeInstanceOf(AudienceError);
    expect((err as AudienceError).reauth).toBe(true);
    expect(toShares(new Map())).toEqual([]);
  });
});

describe("Meta signed requests", () => {
  const sign = (payload: object, secret: string) => {
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = createHmac("sha256", secret).update(body).digest("base64url");
    return `${sig}.${body}`;
  };

  it("reads the user from a request signed with the app secret", () => {
    const req = sign(
      { algorithm: "HMAC-SHA256", issued_at: 1794211200, user_id: "17841400000000000" },
      "s3cret",
    );
    expect(parseSignedRequest(req, "s3cret")).toEqual({
      userId: "17841400000000000",
      issuedAt: 1794211200,
    });
  });

  it("rejects other secrets, tampering, other algorithms and junk", () => {
    const req = sign({ algorithm: "HMAC-SHA256", user_id: "1" }, "s3cret");
    expect(parseSignedRequest(req, "other")).toBeNull();
    const [sig] = req.split(".");
    const forged = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "2" })).toString(
      "base64url",
    );
    expect(parseSignedRequest(`${sig}.${forged}`, "s3cret")).toBeNull();
    expect(
      parseSignedRequest(sign({ algorithm: "none", user_id: "1" }, "s3cret"), "s3cret"),
    ).toBeNull();
    expect(parseSignedRequest("not-a-signed-request", "s3cret")).toBeNull();
    expect(parseSignedRequest("a.b.c", "s3cret")).toBeNull();
  });
});
