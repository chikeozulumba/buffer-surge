import { schema } from "@surge/db";
import { createForecastResponse, type ForecastPayload, forecastRequestStatus } from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_req_owner", email: "owner@requests-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_req_other", email: "other@requests-test.surge.dev" };
const server = setupServer();
const queued: [ForecastPayload, string][] = [];
const jobs = new Map<string, { state: string; failedReason?: string; result?: unknown }>();
const { app, db, sql } = createTestApp({
  requestForecast: async (payload, jobId) => {
    queued.push([payload, jobId]);
  },
  forecastJobState: async (jobId) => jobs.get(jobId) ?? null,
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
    expect(createForecastResponse.parse(await res.json()).jobId).toBe(queued.at(-1)?.[1]);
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

  it("reports how a requested forecast is getting on", async () => {
    const res = await ask({ horizonDays: 3, sources: [] });
    const { jobId } = (await res.json()) as { jobId: string };
    const status = async () =>
      forecastRequestStatus.parse(
        await (
          await app.request(`/api/posts/${postId}/forecasts/requests/${jobId}`, {
            headers: { cookie },
          })
        ).json(),
      );
    expect(await status()).toEqual({ state: "unknown", forecastId: null, message: null });
    jobs.set(jobId, { state: "waiting" });
    expect((await status()).state).toBe("queued");
    jobs.set(jobId, { state: "active" });
    expect((await status()).state).toBe("running");
    jobs.set(jobId, { state: "completed", result: { status: "forecast", forecastId: "f1" } });
    expect(await status()).toEqual({ state: "done", forecastId: "f1", message: null });
    jobs.set(jobId, { state: "completed", result: { status: "skipped", reason: "missing" } });
    expect(await status()).toMatchObject({
      state: "skipped",
      message: "This post is no longer in Buffer.",
    });
    jobs.set(jobId, { state: "failed", failedReason: "1 validation error for ForecastPayload" });
    // The worker's error stays internal.
    expect(await status()).toEqual({
      state: "failed",
      forecastId: null,
      message: "The forecast service couldn't make it. Try again in a moment.",
    });
  });

  it("only reports the post's own requests, to its owner", async () => {
    const other = await app.request(
      `/api/posts/${postId}/forecasts/requests/user-${postId}-7d-x-m1`,
      {
        headers: { cookie: otherCookie },
      },
    );
    expect(other.status).toBe(404);
    const foreign = await app.request(`/api/posts/${postId}/forecasts/requests/refresh-abc`, {
      headers: { cookie },
    });
    expect(foreign.status).toBe(404);
  });

  it("is scoped to the post's owner", async () => {
    expect((await ask({ horizonDays: 7, sources: [] }, otherCookie)).status).toBe(404);
  });
});
