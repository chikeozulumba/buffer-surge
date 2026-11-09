import { schema } from "@surge/db";
import { countryViewResponse, integrationsResponse } from "@surge/shared";
import { GOOGLE_TOKEN_URL, META_GRAPH, YOUTUBE_CHANNELS_URL } from "@surge/sources";
import { symmetricDecrypt } from "better-auth/crypto";
import { and, eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn, TEST_ORIGIN, TEST_SECRET } from "../test-utils.ts";

const OWNER = {
  ...BUFFER_ACCOUNT,
  id: "buf_int_owner",
  email: "owner@integrations-test.surge.dev",
};
const server = setupServer();
const synced: string[] = [];
const calls: { url: string; body: string }[] = [];
// Set to finish the Instagram login without sharing an account.
let shareNone = false;
// The platforms, faked at the fetch the routes are given.
const platformFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  calls.push({ url, body: init?.body ? String(init.body) : "" });
  if (url.startsWith(`${META_GRAPH}/`)) {
    const path = new URL(url).pathname;
    if (path.endsWith("/oauth/access_token")) return Response.json({ access_token: "bisu-token" });
    if (path.endsWith("/debug_token"))
      return Response.json({ data: { is_valid: true, expires_at: 0 } });
    if (path.endsWith("/me"))
      return Response.json({ id: "122-scoped", client_business_id: "9001" });
    if (path.endsWith("/assigned_instagram_accounts")) {
      if (shareNone) return Response.json({ data: [] });
      return Response.json({ data: [{ id: "17841400000000000", username: "studio" }] });
    }
  }
  if (url.startsWith(GOOGLE_TOKEN_URL)) {
    return Response.json({
      access_token: "ya29.access",
      expires_in: 3599,
      refresh_token: "1//refresh",
    });
  }
  if (url.startsWith(YOUTUBE_CHANNELS_URL)) {
    return Response.json({
      items: [
        {
          id: "UC_test",
          snippet: { title: "Studio Channel" },
          statistics: { subscriberCount: "900" },
        },
      ],
    });
  }
  return new Response(null, { status: 200 });
};
const { app, db, sql } = createTestApp({
  integrations: {
    apps: {
      youtube: { clientId: "g-client", clientSecret: "g-secret" },
      instagram: { clientId: "meta-app", clientSecret: "meta-secret", configId: "cfg-42" },
    },
    requestAudienceSync: async (id) => {
      synced.push(id);
    },
    fetch: platformFetch,
  },
});
let cookie = "";
let userId = "";

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  server.resetHandlers(...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER));
  cookie = (await signIn(app)).header();
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  userId = u?.id ?? "";
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  await sql.end();
});

const list = async () =>
  integrationsResponse.parse(
    await (await app.request("/api/integrations", { headers: { cookie } })).json(),
  ).integrations;

describe("audience integrations", () => {
  it("offers the platforms whose app is set up", async () => {
    const [instagram, youtube] = await list();
    expect(instagram).toMatchObject({ platform: "instagram", available: true, connected: false });
    expect(youtube).toMatchObject({ platform: "youtube", available: true, connected: false });
    const res = await app.request("/api/integrations/tiktok/connect", { headers: { cookie } });
    expect(res.status).toBe(404);
  });

  it("connects Instagram through Unified Login, keeping the account and the token's id", async () => {
    const start = await app.request("/api/integrations/instagram/connect", { headers: { cookie } });
    const to = new URL(start.headers.get("location") ?? "");
    expect(to.origin + to.pathname).toBe("https://www.facebook.com/dialog/oauth");
    expect(to.searchParams.get("config_id")).toBe("cfg-42");
    expect(to.searchParams.get("client_id")).toBe("meta-app");
    const state = to.searchParams.get("state") ?? "";
    const stateCookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const done = await app.request(
      `/api/integrations/instagram/callback?code=ig-code&state=${state}`,
      {
        headers: { cookie: `${cookie}; ${stateCookie}` },
      },
    );
    expect(done.headers.get("location")).toBe(
      `${TEST_ORIGIN}/settings/integrations?connected=instagram`,
    );
    const [row] = await db
      .select()
      .from(schema.audienceConnections)
      .where(
        and(
          eq(schema.audienceConnections.userId, userId),
          eq(schema.audienceConnections.platform, "instagram"),
        ),
      );
    expect(row).toMatchObject({
      userId,
      externalId: "17841400000000000",
      scopedUserId: "122-scoped",
      accountName: "@studio",
      expiresAt: null,
      refreshToken: null,
    });
    expect(await symmetricDecrypt({ key: TEST_SECRET, data: row?.accessToken ?? "" })).toBe(
      "bisu-token",
    );
    await app.request("/api/integrations/instagram", { method: "DELETE", headers: { cookie } });
    synced.length = 0;
  });

  it("says so when the Instagram login shared no account", async () => {
    shareNone = true;
    const start = await app.request("/api/integrations/instagram/connect", { headers: { cookie } });
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const stateCookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const done = await app.request(
      `/api/integrations/instagram/callback?code=ig-code&state=${state}`,
      { headers: { cookie: `${cookie}; ${stateCookie}` } },
    );
    shareNone = false;
    expect(done.headers.get("location")).toBe(
      `${TEST_ORIGIN}/settings/integrations?integration=instagram&error=no-account`,
    );
  });

  it("connects YouTube read-only, storing encrypted tokens and queueing a sync", async () => {
    const start = await app.request("/api/integrations/youtube/connect", { headers: { cookie } });
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get("location") ?? "");
    expect(to.origin).toBe("https://accounts.google.com");
    expect(to.searchParams.get("redirect_uri")).toBe(
      `${TEST_ORIGIN}/api/integrations/youtube/callback`,
    );
    const state = to.searchParams.get("state") ?? "";
    const stateCookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(stateCookie).toMatch(/^forecast_oauth_youtube=/);

    // A callback without this browser's state cookie is refused.
    const forged = await app.request(`/api/integrations/youtube/callback?code=c&state=${state}`, {
      headers: { cookie },
    });
    expect(forged.headers.get("location")).toBe(
      `${TEST_ORIGIN}/settings/integrations?integration=youtube&error=state`,
    );

    const done = await app.request(`/api/integrations/youtube/callback?code=c0de&state=${state}`, {
      headers: { cookie: `${cookie}; ${stateCookie}` },
    });
    expect(done.headers.get("location")).toBe(
      `${TEST_ORIGIN}/settings/integrations?connected=youtube`,
    );
    expect(calls.find((c) => c.url === GOOGLE_TOKEN_URL)?.body).toContain("code=c0de");

    const [row] = await db
      .select()
      .from(schema.audienceConnections)
      .where(eq(schema.audienceConnections.userId, userId));
    expect(row).toMatchObject({
      platform: "youtube",
      accountName: "Studio Channel",
      status: "pending",
    });
    expect(row?.accessToken).not.toContain("ya29");
    expect(await symmetricDecrypt({ key: TEST_SECRET, data: row?.refreshToken ?? "" })).toBe(
      "1//refresh",
    );
    expect(synced).toEqual([row?.id]);
    expect((await list())[1]).toMatchObject({
      connected: true,
      accountName: "Studio Channel",
      status: "pending",
    });
  });

  it("shows the user's own audience in a country once synced", async () => {
    const [conn] = await db
      .select()
      .from(schema.audienceConnections)
      .where(eq(schema.audienceConnections.userId, userId));
    await db.insert(schema.audienceSnapshots).values({
      connectionId: conn?.id ?? "",
      userId,
      basis: "views",
      countries: [
        { key: "US", share: 0.5 },
        { key: "NG", share: 0.2 },
      ],
      ages: [{ key: "25-34", share: 0.45 }],
      genders: [
        { key: "male", share: 0.58 },
        { key: "female", share: 0.42 },
      ],
      fetchedAt: new Date(),
    });
    const [channel] = await db
      .insert(schema.bufferChannels)
      .values({
        userId,
        bufferChannelId: "ch_int",
        organizationId: "o",
        name: "s",
        service: "youtube",
      })
      .returning();
    const [post] = await db
      .insert(schema.posts)
      .values({
        userId,
        channelId: channel?.id ?? "",
        bufferPostId: "p_int",
        organizationId: "o",
        status: "draft",
        service: "youtube",
        text: "New video",
        contentHash: "h",
        bufferCreatedAt: new Date(),
        bufferUpdatedAt: new Date(),
      })
      .returning();
    const view = async (code: string) =>
      countryViewResponse.parse(
        await (
          await app.request(`/api/posts/${post?.id}/countries/${code}`, { headers: { cookie } })
        ).json(),
      );
    expect((await view("NG")).audience).toEqual([
      expect.objectContaining({
        platform: "youtube",
        accountName: "Studio Channel",
        basis: "views",
        share: 0.2,
        rank: 2,
        topAge: { key: "25-34", share: 0.45 },
      }),
    ]);
    expect((await view("KE")).audience[0]).toMatchObject({ share: 0, rank: null });
  });

  it("disconnects, revoking the Google grant", async () => {
    calls.length = 0;
    const res = await app.request("/api/integrations/youtube", {
      method: "DELETE",
      headers: { cookie },
    });
    expect(res.status).toBe(204);
    expect(calls[0]?.url).toBe("https://oauth2.googleapis.com/revoke");
    expect(calls[0]?.body).toBe("token=1%2F%2Frefresh");
    expect((await list())[1]).toMatchObject({ connected: false });
    const left = await db
      .select()
      .from(schema.audienceSnapshots)
      .where(eq(schema.audienceSnapshots.userId, userId));
    expect(left).toHaveLength(0);
  });
});
