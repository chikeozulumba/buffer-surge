import { schema } from "@surge/db";
import { preferencesResponse } from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_pref_owner", email: "owner@prefs-test.surge.dev" };
const server = setupServer();
let refreshed: string[][] = [];
let synced = 0;
const { app, db, sql } = createTestApp({
  refreshForecasts: async (ids) => {
    refreshed.push(ids);
  },
  requestSync: async () => {
    synced++;
  },
});
let cookie = "";
let ids: Record<string, string> = {};

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  server.resetHandlers(...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER));
  cookie = (await signIn(app)).header();
  synced = 0; // the sign-in queued its own sync; count only the ones settings changes queue
  const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  if (!owner) throw new Error("owner");
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId: owner.id,
      bufferChannelId: "ch_p",
      organizationId: "o",
      name: "s",
      service: "instagram",
    })
    .returning();
  const base = {
    userId: owner.id,
    channelId: channel?.id ?? "",
    organizationId: "o",
    service: "instagram",
    contentHash: "h",
    text: "x",
    bufferCreatedAt: new Date(),
    bufferUpdatedAt: new Date(),
  };
  const rows = await db
    .insert(schema.posts)
    .values([
      { ...base, bufferPostId: "draft", status: "draft" },
      {
        ...base,
        bufferPostId: "recent",
        status: "sent",
        sentAt: new Date(Date.now() - 86_400_000),
      },
      {
        ...base,
        bufferPostId: "old",
        status: "sent",
        sentAt: new Date(Date.now() - 30 * 86_400_000),
      },
    ])
    .returning();
  ids = Object.fromEntries(rows.map((r) => [r.bufferPostId, r.id]));
});
beforeEach(() => {
  refreshed = [];
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  await sql.end();
});

const put = (body: unknown) =>
  app.request("/api/preferences", {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("/api/preferences", () => {
  it("has no target countries until the user picks them", async () => {
    const res = await app.request("/api/preferences", { headers: { cookie } });
    expect(preferencesResponse.parse(await res.json())).toEqual({
      targetCountries: null,
      recheck: { enabled: true, leadMinutes: 30, dropAlertPct: 20 },
      toursSeen: [],
      dismissedNotices: [],
      shareBenchmarks: false,
      notifications: { alertEmails: true, quietStart: 22, quietEnd: 7 },
    });
  });

  it("saves 1–5 countries and re-forecasts the live posts", async () => {
    const res = await put({ targetCountries: ["GB", "NG"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ targetCountries: ["GB", "NG"] });
    const got = await app.request("/api/preferences", { headers: { cookie } });
    expect(preferencesResponse.parse(await got.json()).targetCountries).toEqual(["GB", "NG"]);
    expect(refreshed).toHaveLength(1);
    expect([...(refreshed[0] ?? [])].sort()).toEqual([ids.draft, ids.recent].sort());
  });

  it("doesn't re-forecast when nothing changed", async () => {
    await put({ targetCountries: ["NG", "GB"] });
    expect(refreshed).toEqual([]);
  });

  it("rejects too few, too many, repeats and unknown countries", async () => {
    for (const targetCountries of [
      [],
      ["GB", "US", "NG", "IN", "DE", "FR"],
      ["GB", "GB"],
      ["XX"],
    ]) {
      expect((await put({ targetCountries })).status).toBe(400);
    }
    expect((await put("nope")).status).toBe(400);
  });

  it("changes the pre-publish check and re-queues checks at the new lead", async () => {
    const putRecheck = (body: unknown) =>
      app.request("/api/preferences/recheck", {
        method: "PUT",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const res = await putRecheck({ enabled: true, leadMinutes: 120, dropAlertPct: 30 });
    expect(res.status).toBe(200);
    expect(preferencesResponse.parse(await res.json()).recheck).toEqual({
      enabled: true,
      leadMinutes: 120,
      dropAlertPct: 30,
    });
    expect(synced).toBe(1);
    // Only the drop threshold changes: nothing to re-queue.
    await putRecheck({ enabled: true, leadMinutes: 120, dropAlertPct: 10 });
    expect(synced).toBe(1);
    for (const bad of [
      { enabled: true, leadMinutes: 7, dropAlertPct: 20 },
      { enabled: "yes" },
      null,
    ]) {
      expect((await putRecheck(bad)).status).toBe(400);
    }
  });

  it("re-makes one post's default forecast on request", async () => {
    const res = await app.request(`/api/posts/${ids.draft}/forecast/refresh`, {
      method: "POST",
      headers: { cookie },
    });
    expect(res.status).toBe(202);
    expect(refreshed).toEqual([[ids.draft]]);
    const bad = await app.request("/api/posts/not-a-uuid/forecast/refresh", {
      method: "POST",
      headers: { cookie },
    });
    expect(bad.status).toBe(404);
  });

  it("remembers finished tours, once each, and forgets them for a replay", async () => {
    const tour = (body: unknown, method = "PUT") =>
      app.request("/api/preferences/tours", {
        method,
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await tour({ tour: "nope" })).status).toBe(400);
    await tour({ tour: "posts" });
    const res = await tour({ tour: "posts" });
    expect(preferencesResponse.parse(await res.json()).toursSeen).toEqual(["posts"]);
    await tour({ tour: "post" });
    const replay = await tour(undefined, "DELETE");
    expect(preferencesResponse.parse(await replay.json()).toursSeen).toEqual([]);
  });

  it("needs a session", async () => {
    expect((await app.request("/api/preferences")).status).toBe(401);
  });
});
