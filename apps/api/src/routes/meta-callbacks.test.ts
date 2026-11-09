import { createHmac } from "node:crypto";
import { schema } from "@surge/db";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn, TEST_ORIGIN } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_meta_owner", email: "owner@meta-test.surge.dev" };
const IG_SECRET = "instagram-app-secret";
const server = setupServer();
const { app, db, sql } = createTestApp({
  integrations: {
    apps: { instagram: { clientId: "meta-app", clientSecret: IG_SECRET, configId: "cfg" } },
  },
});
let userId = "";

const sign = (payload: object, secret = IG_SECRET) => {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${createHmac("sha256", secret).update(body).digest("base64url")}.${body}`;
};
// Meta posts a form, with no Forecast session.
const call = (path: string, signedRequest: string) =>
  app.request(`/api/integrations/instagram/${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ signed_request: signedRequest }).toString(),
  });
async function connect(externalId: string, scopedUserId: string) {
  await db.delete(schema.audienceConnections).where(eq(schema.audienceConnections.userId, userId));
  const [row] = await db
    .insert(schema.audienceConnections)
    .values({
      userId,
      platform: "instagram",
      externalId,
      scopedUserId,
      accountName: "@studio",
      accessToken: "enc",
      status: "ok",
    })
    .returning();
  await db.insert(schema.audienceSnapshots).values({
    connectionId: row?.id ?? "",
    userId,
    basis: "followers",
    countries: [{ key: "GB", share: 1 }],
    ages: [],
    genders: [],
    fetchedAt: new Date(),
  });
}
const connections = () =>
  db.select().from(schema.audienceConnections).where(eq(schema.audienceConnections.userId, userId));

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  server.resetHandlers(...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER));
  await signIn(app);
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  userId = u?.id ?? "";
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  await sql.end();
});

describe("Meta callbacks", () => {
  it("refuses requests not signed with the Meta app secret", async () => {
    await connect("1784-pro", "26-scoped");
    const forged = sign({ algorithm: "HMAC-SHA256", user_id: "26-scoped" }, "someone-else");
    expect((await call("deauthorize", forged)).status).toBe(400);
    expect((await call("data-deletion", forged)).status).toBe(400);
    expect(await connections()).toHaveLength(1);
  });

  it("deauthorize removes the user's connection and audience, by either Instagram id", async () => {
    await connect("1784-pro", "26-scoped");
    const res = await call("deauthorize", sign({ algorithm: "HMAC-SHA256", user_id: "26-scoped" }));
    expect(res.status).toBe(200);
    expect(await connections()).toHaveLength(0);
    const snaps = await db
      .select()
      .from(schema.audienceSnapshots)
      .where(eq(schema.audienceSnapshots.userId, userId));
    expect(snaps).toHaveLength(0);
    await connect("1784-pro", "26-scoped");
    await call("deauthorize", sign({ algorithm: "HMAC-SHA256", user_id: "1784-pro" }));
    expect(await connections()).toHaveLength(0);
  });

  it("data deletion removes the data and answers with a code and a status page", async () => {
    await connect("1784-pro", "26-scoped");
    const res = await call(
      "data-deletion",
      sign({ algorithm: "HMAC-SHA256", user_id: "1784-pro" }),
    );
    const body = (await res.json()) as { url: string; confirmation_code: string };
    expect(body.confirmation_code).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(body.url).toBe(
      `${TEST_ORIGIN}/api/integrations/instagram/data-deletion/${body.confirmation_code}`,
    );
    expect(await connections()).toHaveLength(0);

    const page = await app.request(new URL(body.url).pathname);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Your Instagram data was deleted from Forecast");
    const unknown = await app.request("/api/integrations/instagram/data-deletion/notarealcode1");
    expect(unknown.status).toBe(404);
    const [row] = await db
      .select()
      .from(schema.dataDeletionRequests)
      .where(eq(schema.dataDeletionRequests.code, body.confirmation_code));
    expect(row).toMatchObject({ platform: "instagram", removed: 1 });
  });

  it("still confirms a deletion when nothing was stored", async () => {
    const res = await call(
      "data-deletion",
      sign({ algorithm: "HMAC-SHA256", user_id: "never-connected" }),
    );
    const body = (await res.json()) as { confirmation_code: string };
    const [row] = await db
      .select()
      .from(schema.dataDeletionRequests)
      .where(eq(schema.dataDeletionRequests.code, body.confirmation_code));
    expect(row?.removed).toBe(0);
  });
});
