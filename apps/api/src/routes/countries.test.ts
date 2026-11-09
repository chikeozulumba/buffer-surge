import { schema } from "@surge/db";
import {
  countryAnalysisRequestStatus,
  countryViewResponse,
  createCountryAnalysisResponse,
  type ForecastPayload,
  keywordCacheKey,
  type TrendsKeywordPayload,
} from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";
import { countryLocalTime } from "./countries.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_cty_owner", email: "owner@countries-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_cty_other", email: "other@countries-test.surge.dev" };
const server = setupServer();
const queued: [ForecastPayload, string][] = [];
const jobs = new Map<string, { state: string; result?: unknown }>();
const cache = new Map<string, string>();
const keywordJobs: [TrendsKeywordPayload, string][] = [];
const { app, db, sql } = createTestApp({
  trends: {
    getCached: async (key) => cache.get(key) ?? null,
    enqueueKeyword: async (payload, jobId) => {
      keywordJobs.push([payload, jobId]);
    },
  },
  requestForecast: async (payload, jobId) => {
    queued.push([payload, jobId]);
  },
  forecastJobState: async (jobId) => jobs.get(jobId) ?? null,
});
let cookie = "";
let otherCookie = "";
let ownerId = "";
const ids = { scheduled: "", draft: "" };
// Tuesday 10 November 2026, 13:00 UTC.
const DUE = new Date("2026-11-10T13:00:00Z");

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  const record = { tokenRequests: [], graphql: [] };
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  ownerId = owner?.id ?? "";
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId: ownerId,
      bufferChannelId: "ch_cty",
      organizationId: "o",
      name: "s",
      service: "instagram",
    })
    .returning();
  const post = async (bufferPostId: string, status: string, dueAt: Date | null) => {
    const [p] = await db
      .insert(schema.posts)
      .values({
        userId: ownerId,
        channelId: channel?.id ?? "",
        bufferPostId,
        organizationId: "o",
        status,
        service: "instagram",
        text: "Knitwear drops Friday #autumn",
        contentHash: "v2",
        dueAt,
        bufferCreatedAt: new Date(),
        bufferUpdatedAt: new Date(),
      })
      .returning();
    return p?.id ?? "";
  };
  ids.scheduled = await post("p_cty1", "scheduled", DUE);
  ids.draft = await post("p_cty2", "draft", null);
  await db.insert(schema.forecasts).values({
    postId: ids.scheduled,
    userId: ownerId,
    contentHash: "v2",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "channel-baseline",
    targetMetric: "impressions",
    days: Array.from({ length: 8 }, (_, day) => ({ day, p10: 500, p50: 1000, p90: 2000 })),
    drivers: [],
    explanation: "",
    llmMode: "offline",
    countryScores: [{ country: "NG", fit: 0.4, term: "knitwear" }],
    topics: ["knitwear", "autumn"],
  });
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await sql.end();
});

const view = async (postId: string, code: string, c = cookie) =>
  app.request(`/api/posts/${postId}/countries/${code}`, { headers: { cookie: c } });
const ask = (postId: string, code: string, c = cookie) =>
  app.request(`/api/posts/${postId}/countries/${code}`, {
    method: "POST",
    headers: { cookie: c },
  });

describe("local time in a country", () => {
  it("names the day and time, spanning a country's zones", () => {
    expect(countryLocalTime(DUE, "NG")).toEqual({ label: "Tue 14:00", zones: 1, waking: true });
    // The US spans Hawaii to the east coast (and more): 03:00 in Hawaii is night.
    const us = countryLocalTime(DUE, "US");
    expect(us?.zones).toBeGreaterThan(3);
    expect(us?.label).toMatch(/^Tue \d\d:\d\d–\d\d:\d\d$/);
    expect(us?.waking).toBe(false);
    expect(countryLocalTime(new Date("2026-11-10T02:00:00Z"), "GB")?.waking).toBe(false);
  });
});

describe("country view", () => {
  it("shows the fit, local time and World Bank facts before any analysis", async () => {
    const res = await view(ids.scheduled, "ng");
    expect(res.status).toBe(200);
    const body = countryViewResponse.parse(await res.json());
    expect(body).toMatchObject({
      country: "NG",
      name: "Nigeria",
      fit: 0.4,
      term: "knitwear",
      localTime: { label: "Tue 14:00", waking: true },
      analysis: null,
    });
    // X doesn't publish trends for Sierra Leone (a real X poll may have run for Nigeria).
    expect(countryViewResponse.parse(await (await view(ids.scheduled, "SL")).json()).xTrends).toBe(
      false,
    );
    const keys = body.facts.map((f) => f.key);
    expect(keys).toContain("population");
    expect(keys).toContain("internetPct");
    expect(body.facts.every((f) => f.year >= 2015)).toBe(true);
    // No fit for a country the forecast didn't score; drafts have no local time.
    expect(countryViewResponse.parse(await (await view(ids.scheduled, "KE")).json()).fit).toBe(
      null,
    );
    expect(
      countryViewResponse.parse(await (await view(ids.draft, "NG")).json()).localTime,
    ).toBeNull();
  });

  it("queues an analysis with the facts and local time, and reports its progress", async () => {
    const res = await ask(ids.scheduled, "NG");
    expect(res.status).toBe(202);
    const { jobId } = createCountryAnalysisResponse.parse(await res.json());
    expect(jobId).toMatch(new RegExp(`^country-${ids.scheduled}-NG-m\\d+$`));
    const [payload] = queued.at(-1) ?? [];
    expect(payload).toMatchObject({
      postId: ids.scheduled,
      reason: "country",
      country: "NG",
      context: { name: "Nigeria", localTime: "Tue 14:00", waking: true },
    });
    expect(payload?.context?.facts.length).toBeGreaterThan(5);

    const status = async () =>
      countryAnalysisRequestStatus.parse(
        await (
          await app.request(`/api/posts/${ids.scheduled}/countries/NG/requests/${jobId}`, {
            headers: { cookie },
          })
        ).json(),
      );
    jobs.set(jobId, { state: "active" });
    expect((await status()).state).toBe("running");
    jobs.set(jobId, { state: "completed", result: { status: "country", analysisId: "a1" } });
    expect(await status()).toEqual({ state: "done", analysisId: "a1", message: null });
    jobs.set(jobId, { state: "completed", result: { status: "skipped", reason: "no-forecast" } });
    expect((await status()).message).toMatch(/doesn't have a forecast/);
  });

  it("returns the latest analysis, stale once the post changes", async () => {
    const [a] = await db
      .insert(schema.countryAnalyses)
      .values({
        postId: ids.scheduled,
        userId: ownerId,
        country: "NG",
        contentHash: "v2",
        summary: "Ties into a live trend.",
        factors: [{ kind: "timing", title: "Daytime there", detail: "14:00.", effect: "helps" }],
        trends: [{ term: "knitwear", source: "x", volume: 1200, similarity: 0.7, matched: true }],
        llmMode: "live",
      })
      .returning();
    let body = countryViewResponse.parse(await (await view(ids.scheduled, "NG")).json());
    expect(body.analysis).toMatchObject({ id: a?.id, llmMode: "live", stale: false });
    await db
      .update(schema.posts)
      .set({ contentHash: "v3" })
      .where(eq(schema.posts.id, ids.scheduled));
    body = countryViewResponse.parse(await (await view(ids.scheduled, "NG")).json());
    expect(body.analysis?.stale).toBe(true);
  });

  it("includes holidays near the post, languages and recent headlines", async () => {
    const fetchedAt = new Date();
    await db.delete(schema.publicHolidays).where(eq(schema.publicHolidays.country, "SL"));
    await db.delete(schema.newsEvents).where(eq(schema.newsEvents.country, "SL"));
    await db.insert(schema.publicHolidays).values([
      // DUE is Tue 10 Nov 2026, 13:00 UTC: 13:00 in Sierra Leone (UTC+0).
      {
        country: "SL",
        date: "2026-11-10",
        name: "Test Day",
        localName: "Test Day",
        national: true,
        fetchedAt,
      },
      {
        country: "SL",
        date: "2026-11-12",
        name: "Later Day",
        localName: "Later Day",
        national: false,
        fetchedAt,
      },
      {
        country: "SL",
        date: "2026-12-25",
        name: "Christmas Day",
        localName: "Christmas Day",
        national: true,
        fetchedAt,
      },
    ]);
    await db.insert(schema.newsEvents).values([
      {
        country: "SL",
        category: "politics",
        title: "Parliament debates budget",
        url: "https://news.example/sl-budget",
        domain: "news.example",
        language: "English",
        seenAt: new Date(Date.now() - 3600_000),
        fetchedAt,
      },
      {
        country: "SL",
        category: "crisis",
        title: "Old flood story",
        url: "https://news.example/sl-flood",
        domain: "news.example",
        language: "English",
        seenAt: new Date(Date.now() - 5 * 86_400_000),
        fetchedAt,
      },
    ]);
    try {
      const body = countryViewResponse.parse(await (await view(ids.scheduled, "SL")).json());
      expect(body.holidays.map((h) => [h.name, h.onPostDay])).toEqual([
        ["Test Day", true],
        ["Later Day", false],
      ]);
      // Most widely spoken first: Krio, then English (the official language).
      expect(body.languages[0]?.name).toBe("Krio");
      expect(body.languages.find((l) => l.name === "English")?.official).toBe(true);
      expect(body.news.map((n) => n.title)).toEqual(["Parliament debates budget"]);
      await ask(ids.scheduled, "SL");
      const [payload] = queued.at(-1) ?? [];
      expect(payload?.context?.holidays[0]).toMatchObject({ name: "Test Day", onPostDay: true });
      expect(payload?.context?.news).toEqual([
        { title: "Parliament debates budget", category: "politics", domain: "news.example" },
      ]);
    } finally {
      await db.delete(schema.publicHolidays).where(eq(schema.publicHolidays.country, "SL"));
      await db.delete(schema.newsEvents).where(eq(schema.newsEvents.country, "SL"));
    }
  });

  it("shows search interest in the post's main topic, fetched through the keyword job", async () => {
    cache.clear();
    keywordJobs.length = 0;
    let body = countryViewResponse.parse(await (await view(ids.scheduled, "GH")).json());
    expect(body.searchInterest).toEqual({ status: "pending", term: "knitwear" });
    expect(keywordJobs[0]?.[0]).toEqual({ term: "knitwear", country: "GH" });
    expect(keywordJobs[0]?.[1]).toMatch(/^kw-GH-/);

    // The worker caches 7 days of hourly points: flat, then 50% higher in the last day.
    const end = Date.parse("2026-11-09T12:00:00Z");
    const points = Array.from({ length: 168 }, (_, i) => ({
      ts: new Date(end - (167 - i) * 3_600_000).toISOString(),
      value: i >= 144 ? 60 : 40,
    }));
    const write = (sample: boolean, vendor: string) =>
      cache.set(
        keywordCacheKey("GH", "knitwear"),
        JSON.stringify({
          term: "knitwear",
          country: "GH",
          vendor,
          sample,
          fetchedAt: new Date().toISOString(),
          points,
        }),
      );
    write(false, "dataforseo");
    body = countryViewResponse.parse(await (await view(ids.scheduled, "GH")).json());
    expect(body.searchInterest).toMatchObject({
      status: "ready",
      vendor: "dataforseo",
      change: 0.5,
    });
    await ask(ids.scheduled, "GH");
    expect(queued.at(-1)?.[0].context?.searchInterest).toEqual({
      term: "knitwear",
      change: 0.5,
      vendor: "dataforseo",
    });
    // Sample data is shown as such, and kept out of the note.
    write(true, "fake");
    await ask(ids.scheduled, "GH");
    expect(queued.at(-1)?.[0].context?.searchInterest).toBeNull();
  });

  it("refuses posts without a forecast, other people's posts and unknown countries", async () => {
    expect((await ask(ids.draft, "NG")).status).toBe(409);
    expect((await ask(ids.scheduled, "NG", otherCookie)).status).toBe(404);
    expect((await view(ids.scheduled, "NG", otherCookie)).status).toBe(404);
    expect((await view(ids.scheduled, "ZZ")).status).toBe(404);
    const other = await app.request(
      `/api/posts/${ids.scheduled}/countries/NG/requests/captions-${ids.scheduled}-m1`,
      { headers: { cookie } },
    );
    expect(other.status).toBe(404);
  });
});
