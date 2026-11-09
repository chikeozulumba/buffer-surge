import { schema } from "@surge/db";
import { DELETE_ACCOUNT_PHRASE } from "@surge/shared";
import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn, TEST_SECRET } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_delete_owner", email: "owner@account-test.surge.dev" };
const server = setupServer();
const calls: { url: string; body: string }[] = [];
const { app, db, sql } = createTestApp({
  integrations: {
    apps: { youtube: { clientId: "g-client", clientSecret: "g-secret" } },
    fetch: async (input, init) => {
      calls.push({ url: String(input), body: init?.body ? String(init.body) : "" });
      return new Response(null, { status: 200 });
    },
  },
});
let cookie = "";
let userId = "";

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(eq(schema.user.email, OWNER.email));
  server.resetHandlers(...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER));
  cookie = (await signIn(app)).header();
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  userId = u?.id ?? "";
  await db.insert(schema.userPreferences).values({ userId, targetCountries: ["NG"] });
  await db.insert(schema.audienceConnections).values({
    userId,
    platform: "youtube",
    externalId: "UC_delete",
    accountName: "Studio",
    accessToken: await symmetricEncrypt({ key: TEST_SECRET, data: "ya29.access" }),
    refreshToken: await symmetricEncrypt({ key: TEST_SECRET, data: "1//delete-refresh" }),
  });
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(eq(schema.user.email, OWNER.email));
  await sql.end();
});

const del = (body: unknown, headers: Record<string, string> = { cookie }) =>
  app.request("/api/account", {
    method: "DELETE",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("deleting an account", () => {
  it("needs a session", async () => {
    expect((await del({ confirm: DELETE_ACCOUNT_PHRASE }, {})).status).toBe(401);
  });

  it("needs the typed confirmation", async () => {
    expect((await del({})).status).toBe(400);
    expect((await del({ confirm: "delete" })).status).toBe(400);
    const [u] = await db.select().from(schema.user).where(eq(schema.user.id, userId));
    expect(u).toBeDefined();
  });

  it("revokes Google, deletes the user and everything of theirs, and signs them out", async () => {
    const res = await del({ confirm: DELETE_ACCOUNT_PHRASE });
    expect(res.status).toBe(204);

    const revoke = calls.find((c) => c.url === "https://oauth2.googleapis.com/revoke");
    expect(revoke?.body).toContain("token=1%2F%2Fdelete-refresh");

    expect(await db.select().from(schema.user).where(eq(schema.user.id, userId))).toEqual([]);
    expect(await db.select().from(schema.account).where(eq(schema.account.userId, userId))).toEqual(
      [],
    );
    expect(await db.select().from(schema.session).where(eq(schema.session.userId, userId))).toEqual(
      [],
    );
    expect(
      await db
        .select()
        .from(schema.userPreferences)
        .where(eq(schema.userPreferences.userId, userId)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.audienceConnections)
        .where(eq(schema.audienceConnections.userId, userId)),
    ).toEqual([]);

    // The browser's session cookie is cleared, and the old one no longer works.
    const cleared = res.headers.getSetCookie().find((c) => c.includes("session_token="));
    expect(cleared).toMatch(/max-age=0/i);
    expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(401);
  });
});
