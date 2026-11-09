import { randomUUID } from "node:crypto";
import { schema } from "@surge/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { rebuildBenchmarks } from "./benchmarks.ts";
import { cleanup, createConnection, createTestDb } from "./test-utils.ts";

const { db, sql } = createTestDb();
const NOW = new Date("2026-11-09T12:00:00Z");
// Test-only platform names, so other rows in the dev database don't interfere.
const BIG = "benchtest-big";
const SMALL = "benchtest-small";

afterAll(async () => {
  await cleanup(db);
  await sql.end();
});

/** An account with `values.length` sent image posts in the evening (London), each with a day-7 total. */
async function account(service: string, values: number[], share = true) {
  const { userId } = await createConnection(db);
  await db
    .insert(schema.userPreferences)
    .values({ userId, targetCountries: ["GB"], shareBenchmarks: share });
  const [ch] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: randomUUID(),
      organizationId: "o",
      name: "c",
      service,
      timezone: "Europe/London",
    })
    .returning();
  for (const [i, value] of values.entries()) {
    const sentAt = new Date(Date.parse("2026-11-01T18:30:00Z") - i * 86_400_000);
    const [p] = await db
      .insert(schema.posts)
      .values({
        userId,
        channelId: ch?.id ?? "",
        bufferPostId: randomUUID(),
        organizationId: "o",
        status: "sent",
        service,
        text: "Photo of the day",
        assets: [{ mimeType: "image/jpeg" }],
        sentAt,
        contentHash: "h",
        bufferCreatedAt: sentAt,
        bufferUpdatedAt: sentAt,
      } as typeof schema.posts.$inferInsert)
      .returning();
    await db.insert(schema.postMetricsDaily).values({
      postId: p?.id ?? "",
      userId,
      day: 7,
      metric: "impressions",
      type: "impressions",
      unit: "count",
      value,
      capturedAt: sentAt,
      syncedAt: sentAt,
    });
  }
}

describe("rebuildBenchmarks", () => {
  it("keeps only groups with 20+ opted-in accounts, capping each account at 50 posts", async () => {
    for (let i = 0; i < 20; i++) await account(BIG, [1000 + i * 100]);
    // One heavy poster: 60 posts, only 50 count.
    await account(
      BIG,
      Array.from({ length: 60 }, () => 5000),
    );
    // Not opted in: left out entirely.
    await account(BIG, [1_000_000], false);
    for (let i = 0; i < 19; i++) await account(SMALL, [500]);

    const r = await rebuildBenchmarks({ db, now: () => NOW });
    expect(r.kept).toBeGreaterThanOrEqual(3);
    const big = await db.select().from(schema.benchmarks).where(eq(schema.benchmarks.service, BIG));
    expect(big.map((b) => `${b.contentType}|${b.daypart}`).sort()).toEqual([
      "any|any",
      "image|any",
      "image|evening",
    ]);
    const g = big.find((b) => b.daypart === "evening");
    expect(g).toMatchObject({ metric: "impressions", accounts: 21, posts: 70 });
    expect(g?.p75).toBeLessThan(1_000_000);
    expect(g?.p50).toBe(5000);
    const small = await db
      .select()
      .from(schema.benchmarks)
      .where(eq(schema.benchmarks.service, SMALL));
    expect(small).toHaveLength(0);
  });
});
