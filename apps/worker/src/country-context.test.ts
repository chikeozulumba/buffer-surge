import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { schema } from "@surge/db";
import { QUEUES } from "@surge/shared";
import { GDELT_URL, NAGER_URL, type NewsProvider } from "@surge/sources";
import { Queue } from "bullmq";
import { and, eq } from "drizzle-orm";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { refreshHolidays, refreshNews } from "./country-context.ts";
import { createRedis } from "./redis.ts";
import { reconcileCountryContext } from "./schedule.ts";
import { cleanup, createConnection, createTestDb } from "./test-utils.ts";

// A test-only country code, so real rows in the same database are untouched.
const C = "Q4";
const fixture = (name: string) =>
  readFile(new URL(`../../../packages/sources/src/fixtures/${name}`, import.meta.url), "utf8");
const nager = await fixture("nager-ng-2026.json");
const gdelt = await fixture("gdelt-ng-politics.json");
const years: string[] = [];
const queries: string[] = [];
const server = setupServer(
  http.get(`${NAGER_URL}/:year/:country`, ({ params }) => {
    years.push(String(params.year));
    // Only 2026 is recorded; 2027 is "not covered" to exercise the 404 path.
    return params.year === "2026"
      ? new HttpResponse(nager, { headers: { "content-type": "application/json" } })
      : new HttpResponse(null, { status: 404 });
  }),
  http.get(GDELT_URL, ({ request }) => {
    queries.push(new URL(request.url).searchParams.get("query") ?? "");
    return new HttpResponse(gdelt, { headers: { "content-type": "application/json" } });
  }),
);
const { db, sql } = createTestDb();

async function wipe() {
  await db.delete(schema.publicHolidays).where(eq(schema.publicHolidays.country, C));
  await db.delete(schema.newsEvents).where(eq(schema.newsEvents.country, C));
}
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(async () => {
  years.length = 0;
  queries.length = 0;
  await wipe();
});
afterAll(async () => {
  server.close();
  await wipe();
  await cleanup(db);
  await sql.end();
});

describe("refreshHolidays", () => {
  it("stores this year's and next year's holidays, replacing old rows", async () => {
    const now = () => new Date("2026-11-09T12:00:00Z");
    expect(await refreshHolidays({ db, now }, C)).toEqual({ country: C, holidays: 10 });
    expect(years).toEqual(["2026", "2027"]);
    await refreshHolidays({ db, now }, C);
    const rows = await db
      .select()
      .from(schema.publicHolidays)
      .where(eq(schema.publicHolidays.country, C));
    expect(rows).toHaveLength(10);
    expect(rows.find((r) => r.date === "2026-12-25")).toMatchObject({
      name: "Christmas Day",
      national: true,
    });
  });
});

describe("refreshNews", () => {
  it("stores articles once each, and drops ones over a week old", async () => {
    const now = () => new Date("2026-11-09T12:00:00Z");
    const r = await refreshNews({ db, now }, C, "politics");
    expect(r.articles).toBeGreaterThan(3);
    expect(queries[0]).toMatch(/theme:ELECTION/);
    expect(queries[0]).toMatch(/\) sourcelang:english$/);
    await refreshNews({ db, now }, C, "politics");
    const rows = await db.select().from(schema.newsEvents).where(eq(schema.newsEvents.country, C));
    expect(rows).toHaveLength(r.articles);
    expect(rows.every((a) => a.category === "politics")).toBe(true);
    // Ten days later the same articles are past the week: pruned.
    await refreshNews({ db, now: () => new Date("2026-11-19T12:00:00Z") }, C, "crisis");
    const old = await db
      .select()
      .from(schema.newsEvents)
      .where(and(eq(schema.newsEvents.country, C), eq(schema.newsEvents.category, "politics")));
    expect(old).toHaveLength(0);
  });
});

describe("refreshNews with several sources", () => {
  const now = () => new Date("2026-11-09T12:00:00Z");
  const article = (url: string) => ({
    url,
    title: `Headline ${url}`,
    domain: "example.com",
    language: "en",
    seenAt: new Date("2026-11-09T10:00:00Z"),
  });
  const provider = (
    id: string,
    result: () => Promise<ReturnType<typeof article>[]>,
  ): NewsProvider => ({
    id,
    name: id,
    supports: (country) => country === C,
    fetch: result,
  });

  it("keeps what the working sources found when another fails, recording each article's source", async () => {
    const r = await refreshNews(
      {
        db,
        now,
        providers: [
          provider("down", async () => {
            throw new Error("GDELT responded 429");
          }),
          provider("up", async () => [
            article("https://example.com/a"),
            article("https://example.com/b"),
          ]),
          provider("elsewhere", async () => [article("https://example.com/c")]),
        ].map((p, i) => (i === 2 ? { ...p, supports: () => false } : p)),
      },
      C,
      "crisis",
    );
    expect(r.articles).toBe(2);
    expect(r.sources).toEqual({ down: "failed: GDELT responded 429", up: 2 });
    const rows = await db.select().from(schema.newsEvents).where(eq(schema.newsEvents.country, C));
    expect(rows.map((x) => x.source)).toEqual(["up", "up"]);
  });

  it("fails, so the job retries, only when every source fails", async () => {
    const down = provider("down", async () => {
      throw new Error("fetch failed");
    });
    await expect(refreshNews({ db, now, providers: [down] }, C, "politics")).rejects.toThrow(
      /every news source failed/,
    );
  });
});

describe("reconcileCountryContext", () => {
  it("schedules holidays weekly and both news kinds every 3 hours per targeted country", async () => {
    const { userId } = await createConnection(db);
    await db.insert(schema.userPreferences).values({ userId, targetCountries: [C] });
    const connection = createRedis(process.env.REDIS_URL ?? "redis://localhost:6379");
    const queue = new Queue(QUEUES.countryContext, {
      connection,
      prefix: `surge-test-${randomUUID().slice(0, 8)}`,
    });
    try {
      const now = () => new Date("2026-11-09T12:00:00Z");
      const a = await reconcileCountryContext(db, queue, now);
      await reconcileCountryContext(db, queue, now);
      const keys = (await queue.getJobSchedulers()).map((s) => s.key);
      expect(keys).toEqual(
        expect.arrayContaining([`ctx-${C}-holidays`, `ctx-${C}-politics`, `ctx-${C}-crisis`]),
      );
      const immediate = (await queue.getJobs(["waiting"])).filter((j) => /-s\d+$/.test(j.id ?? ""));
      expect(immediate.length).toBe(a.queuedNow);
      expect(immediate.some((j) => j.id?.startsWith(`ctx-${C}-holidays-`))).toBe(true);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
      connection.disconnect();
    }
  });
});
