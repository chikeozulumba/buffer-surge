import { schema } from "@surge/db";
import { countryViewResponse, integrationsResponse } from "@surge/shared";
import { GOOGLE_TOKEN_URL, YOUTUBE_CHANNELS_URL } from "@surge/sources";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq, inArray } from "drizzle-orm";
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
// The platforms, faked at the fetch the routes are given.
const platformFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  calls.push({ url, body: init?.body ? String(init.body) : "" });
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
    apps: { youtube: { clientId: "g-client", clientSecret: "g-secret" } },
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
  it("offers only platforms whose app is set up", async () => {
    const [instagram, youtube] = await list();
    expect(instagram).toMatchObject({ platform: "instagram", available: false, connected: false });
    expect(youtube).toMatchObject({ platform: "youtube", available: true, connected: false });
    const res = await app.request("/api/integrations/instagram/connect", { headers: { cookie } });
    expect(res.status).toBe(404);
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
      `${TEST_ORIGIN}/settings?integration=youtube&error=state`,
    );

    const done = await app.request(`/api/integrations/youtube/callback?code=c0de&state=${state}`, {
      headers: { cookie: `${cookie}; ${stateCookie}` },
    });
    expect(done.headers.get("location")).toBe(`${TEST_ORIGIN}/settings?connected=youtube`);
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
