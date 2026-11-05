import { schema } from "@surge/db";
import {
  CAPTION_REQUESTS_PER_DAY,
  type CaptionVariant,
  captionsRequestStatus,
  captionsResponse,
  createCaptionsResponse,
  type ForecastPayload,
} from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_cap_owner", email: "owner@captions-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_cap_other", email: "other@captions-test.surge.dev" };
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
let ownerId = "";
const ids = { scheduled: "", sent: "", unforecast: "" };

const VARIANT: CaptionVariant = {
  text: "Drops Friday. Which colour? #autumn",
  angle: "Ends with a question",
  changes: ["Asks a question"],
  lift: 0.04,
  p10: 520,
  p50: 1040,
  p90: 2080,
  sensitive: false,
  sensitiveReason: null,
  trendFit: 0.4,
};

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
      bufferChannelId: "ch_c",
      organizationId: "o",
      name: "s",
      service: "instagram",
    })
    .returning();
  const post = async (bufferPostId: string, status: string) => {
    const [p] = await db
      .insert(schema.posts)
      .values({
        userId: ownerId,
        channelId: channel?.id ?? "",
        bufferPostId,
        organizationId: "o",
        status,
        service: "instagram",
        text: "Drops Friday #autumn",
        contentHash: "v2",
        bufferCreatedAt: new Date(),
        bufferUpdatedAt: new Date(),
      })
      .returning();
    return p?.id ?? "";
  };
  ids.scheduled = await post("p_c1", "scheduled");
  ids.sent = await post("p_c2", "sent");
  ids.unforecast = await post("p_c3", "draft");
  const forecast = (postId: string) => ({
    postId,
    userId: ownerId,
    contentHash: "v2",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "channel-baseline",
    targetMetric: "impressions",
    days: Array.from({ length: 8 }, (_, day) => ({ day, p10: 500, p50: 1000, p90: 2000 })),
    drivers: [],
    explanation: "",
    topics: [],
    llmMode: "offline",
  });
  await db.insert(schema.forecasts).values([forecast(ids.scheduled), forecast(ids.sent)]);
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await sql.end();
});

const ask = (postId: string, c = cookie) =>
  app.request(`/api/posts/${postId}/captions`, { method: "POST", headers: { cookie: c } });
const latest = async (postId: string, c = cookie) =>
  app.request(`/api/posts/${postId}/captions`, { headers: { cookie: c } });

describe("caption ideas", () => {
  it("queues ideas for an unsent post with a forecast", async () => {
    const res = await ask(ids.scheduled);
    expect(res.status).toBe(202);
    const { jobId } = createCaptionsResponse.parse(await res.json());
    expect(queued.at(-1)).toEqual([{ postId: ids.scheduled, reason: "captions" }, jobId]);
    expect(jobId).toMatch(new RegExp(`^captions-${ids.scheduled}-m\\d+$`));
  });

  it("refuses sent posts, posts without a forecast, and other people's posts", async () => {
    expect((await ask(ids.sent)).status).toBe(409);
    expect((await ask(ids.unforecast)).status).toBe(409);
    expect((await ask(ids.scheduled, otherCookie)).status).toBe(404);
    expect((await latest(ids.scheduled, otherCookie)).status).toBe(404);
  });

  it("returns the latest ideas, marked stale once the post has changed", async () => {
    expect(captionsResponse.parse(await (await latest(ids.scheduled)).json())).toEqual({
      captions: null,
    });
    const base = {
      postId: ids.scheduled,
      userId: ownerId,
      targetMetric: "impressions",
      original: { p10: 500, p50: 1000, p90: 2000 },
      basis: "typical",
      llmMode: "offline",
    };
    await db.insert(schema.captionVariants).values([
      { ...base, contentHash: "v1", variants: [], createdAt: new Date(Date.now() - 60_000) },
      { ...base, contentHash: "v2", variants: [VARIANT] },
    ]);
    const { captions } = captionsResponse.parse(await (await latest(ids.scheduled)).json());
    expect(captions).toMatchObject({ stale: false, basis: "typical", variants: [VARIANT] });
    await db
      .update(schema.posts)
      .set({ contentHash: "v3" })
      .where(eq(schema.posts.id, ids.scheduled));
    const after = captionsResponse.parse(await (await latest(ids.scheduled)).json());
    expect(after.captions?.stale).toBe(true);
  });

  it("reports how a request is getting on", async () => {
    const jobId = `captions-${ids.scheduled}-m1`;
    const status = async () =>
      captionsRequestStatus.parse(
        await (
          await app.request(`/api/posts/${ids.scheduled}/captions/requests/${jobId}`, {
            headers: { cookie },
          })
        ).json(),
      );
    expect((await status()).state).toBe("unknown");
    jobs.set(jobId, { state: "active" });
    expect((await status()).state).toBe("running");
    jobs.set(jobId, { state: "completed", result: { status: "captions", captionsId: "c1" } });
    expect(await status()).toEqual({ state: "done", captionsId: "c1", message: null });
    jobs.set(jobId, { state: "completed", result: { status: "skipped", reason: "sent" } });
    expect((await status()).message).toMatch(/already gone out/);
    jobs.set(jobId, { state: "failed", failedReason: "Traceback…" });
    expect((await status()).message).toBe("Couldn't write caption ideas. Try again in a moment.");
    const foreign = await app.request(
      `/api/posts/${ids.scheduled}/captions/requests/user-${ids.scheduled}-7d-x-m1`,
      { headers: { cookie } },
    );
    expect(foreign.status).toBe(404);
  });

  it("caps requests per day", async () => {
    await db.insert(schema.captionVariants).values(
      Array.from({ length: CAPTION_REQUESTS_PER_DAY }, () => ({
        postId: ids.scheduled,
        userId: ownerId,
        contentHash: "v3",
        targetMetric: "impressions",
        original: { p10: 1, p50: 2, p90: 3 },
        variants: [],
        basis: "typical",
        llmMode: "offline",
      })),
    );
    expect((await ask(ids.scheduled)).status).toBe(429);
  });
});
