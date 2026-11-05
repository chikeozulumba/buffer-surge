import { schema } from "@surge/db";
import type { ForecastPayload } from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_req_owner", email: "owner@requests-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_req_other", email: "other@requests-test.surge.dev" };
const server = setupServer();
const queued: [ForecastPayload, string][] = [];
const { app, db, sql } = createTestApp({
  requestForecast: async (payload, jobId) => {
    queued.push([payload, jobId]);
  },
});
let cookie = "";
let otherCookie = "";
let postId = "";

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  const record = { tokenRequests: [], graphql: [] };
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId: owner?.id ?? "",
      bufferChannelId: "ch_r",
      organizationId: "o",
      name: "s",
      service: "instagram",
    })
    .returning();
  const [post] = await db
    .insert(schema.posts)
    .values({
      userId: owner?.id ?? "",
      channelId: channel?.id ?? "",
      bufferPostId: "p_r",
      organizationId: "o",
      status: "scheduled",
      service: "instagram",
      text: "x",
      contentHash: "h",
      bufferCreatedAt: new Date(),
      bufferUpdatedAt: new Date(),
    })
    .returning();
  postId = post?.id ?? "";
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await sql.end();
});

const ask = (body: unknown, c = cookie) =>
  app.request(`/api/posts/${postId}/forecasts`, {
    method: "POST",
    headers: { cookie: c, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /api/posts/:id/forecasts", () => {
  it("queues a forecast with the chosen timeline and sources", async () => {
    const res = await ask({ horizonDays: 14, sources: ["google_trends"] });
    expect(res.status).toBe(202);
    expect(queued[0]?.[0]).toEqual({
      postId,
      reason: "user",
      horizonDays: 14,
      sources: ["google_trends"],
    });
    expect(queued[0]?.[1]).toMatch(new RegExp(`^user-${postId}-14d-google_trends-m\\d+$`));
  });

  it("rejects timelines and sources it can't do", async () => {
    expect((await ask({ horizonDays: 10, sources: [] })).status).toBe(400);
    expect((await ask({ horizonDays: 7, sources: ["x"] })).status).toBe(400); // X isn't available yet
    expect(
      (await ask({ horizonDays: 7, sources: ["google_trends", "google_trends"] })).status,
    ).toBe(400);
  });

  it("is scoped to the post's owner", async () => {
    expect((await ask({ horizonDays: 7, sources: [] }, otherCookie)).status).toBe(404);
  });
});
