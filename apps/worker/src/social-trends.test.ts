import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { schema } from "@surge/db";
import { QUEUES } from "@surge/shared";
import { Queue } from "bullmq";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRedis } from "./redis.ts";
import { reconcileSocialTrends } from "./schedule.ts";
import { pollSocialTrends, socialSourceCovers, storeTrends } from "./social-trends.ts";
import { cleanup, createTestDb } from "./test-utils.ts";

// Test-only country codes, so real rows in the same database are untouched.
const C = "Q5";
const fixture = (name: string) =>
  readFile(new URL(`../../../packages/sources/src/fixtures/${name}`, import.meta.url), "utf8");
const { db, sql } = createTestDb();
const SOURCES = ["wikipedia", "mastodon", "youtube", "test_social"];
const wipe = () =>
  db
    .delete(schema.trends)
    .where(and(inArray(schema.trends.source, SOURCES), inArray(schema.trends.country, [C, "US"])));

beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await cleanup(db);
  await sql.end();
});

const at = (iso: string) => new Date(iso);

describe("storeTrends", () => {
  it("extends a trend seen again, and restarts one that had expired", async () => {
    const store = (iso: string, traffic: number) =>
      storeTrends(db, {
        source: "test_social",
        country: C,
        items: [
          { term: "Jensen Huang", traffic },
          { term: "jensen  huang", traffic: 1 },
        ],
        polledAt: at(iso),
        ttlMs: 3_600_000,
      });
    expect(await store("2026-11-11T10:00:00Z", 100)).toBe(1); // same normalized term once
    await store("2026-11-11T10:30:00Z", 150);
    const rows = () =>
      db
        .select()
        .from(schema.trends)
        .where(and(eq(schema.trends.source, "test_social"), eq(schema.trends.country, C)));
    expect((await rows())[0]).toMatchObject({
      approxTraffic: 150,
      startedAt: at("2026-11-11T10:00:00Z"),
      expiresAt: at("2026-11-11T11:30:00Z"),
    });
    await store("2026-11-11T14:00:00Z", 90); // past expiry: a new run
    expect((await rows())[0]?.startedAt).toEqual(at("2026-11-11T14:00:00Z"));
  });
});

describe("pollSocialTrends", () => {
  it("stores Wikipedia's most-read with views and a link", async () => {
    const body = await fixture("wikipedia-top-us.json");
    const f = vi.fn<typeof fetch>(async () => new Response(body));
    const r = await pollSocialTrends(
      { db, fetch: f, now: () => at("2026-11-11T08:00:00Z") },
      "wikipedia",
      "US",
    );
    expect(r.items).toBe(6);
    const [top] = await db
      .select()
      .from(schema.trends)
      .where(and(eq(schema.trends.source, "wikipedia"), eq(schema.trends.term, "Jensen Huang")));
    expect(top).toMatchObject({ country: "US", approxTraffic: 224000 });
    expect(top?.news[0]?.url).toBe("https://en.wikipedia.org/wiki/Jensen_Huang");
  });

  it("stores a country's Mastodon hashtags from its server", async () => {
    const body = await fixture("mastodon-trends-tags.json");
    const f = vi.fn<typeof fetch>(async () => new Response(body));
    const r = await pollSocialTrends({ db, fetch: f }, "mastodon", "US");
    expect(r.items).toBeGreaterThan(3);
    expect(String(f.mock.calls[0]?.[0])).toMatch(
      /^https:\/\/mastodon\.social\/api\/v1\/trends\/tags/,
    );
  });

  it("stores YouTube's trending videos only with a key", async () => {
    const body = await fixture("youtube-most-popular.json");
    const f = vi.fn<typeof fetch>(async () => new Response(body));
    expect(await pollSocialTrends({ db, fetch: f }, "youtube", "US")).toMatchObject({
      skipped: "not covered",
    });
    expect(f).not.toHaveBeenCalled();
    const r = await pollSocialTrends({ db, fetch: f, youtubeApiKey: "yt-key" }, "youtube", "US");
    expect(r.items).toBeGreaterThan(0);
    const rows = await db
      .select()
      .from(schema.trends)
      .where(and(eq(schema.trends.source, "youtube"), eq(schema.trends.country, "US")));
    expect(rows[0]?.news[0]?.url).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=/);
  });

  it("knows which sources cover a country", () => {
    expect(socialSourceCovers("mastodon", "GB")).toBe(true);
    expect(socialSourceCovers("mastodon", "NG")).toBe(false);
    expect(socialSourceCovers("wikipedia", "NG")).toBe(true);
    expect(socialSourceCovers("youtube", "NG")).toBe(false);
    expect(socialSourceCovers("youtube", "NG", { youtubeApiKey: "k" })).toBe(true);
  });
});

describe("reconcileSocialTrends", () => {
  it("schedules each covered source and country, and drops YouTube without a key", async () => {
    const connection = createRedis(process.env.REDIS_URL ?? "redis://localhost:6379");
    const queue = new Queue(QUEUES.socialTrends, {
      connection,
      prefix: `surge-test-${randomUUID().slice(0, 8)}`,
    });
    try {
      await reconcileSocialTrends(db, queue, { youtubeApiKey: "k" });
      let keys = (await queue.getJobSchedulers()).map((s) => s.key);
      expect(keys).toEqual(
        expect.arrayContaining(["social-wikipedia-NG", "social-mastodon-GB", "social-youtube-US"]),
      );
      expect(keys).not.toContain("social-mastodon-NG");
      await reconcileSocialTrends(db, queue, {});
      keys = (await queue.getJobSchedulers()).map((s) => s.key);
      expect(keys.some((k) => k.startsWith("social-youtube-"))).toBe(false);
      expect(keys).toContain("social-wikipedia-US");
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
      connection.disconnect();
    }
  });
});
