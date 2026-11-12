import { schema } from "@surge/db";
import { bufferKeyStatus, preferencesResponse } from "@surge/shared";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq, inArray } from "drizzle-orm";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn, TEST_SECRET } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_key_owner", email: "owner@key-test.surge.dev" };
const GOOD = "personal-key-good-1234";
const OTHER_ACCOUNT_KEY = "personal-key-other-5678";
const NO_METRICS = "personal-key-nometrics-9";

const server = setupServer();
const syncs: string[] = [];
const { app, db, sql } = createTestApp({
  requestSync: async (_c, jobId) => void syncs.push(jobId),
});
let cookie = "";
let userId = "";

// Buffer for personal keys: which account each key belongs to, and whether it can read metrics.
const personalKeyHandler = http.post("https://api.buffer.com", async ({ request }) => {
  const auth = request.headers.get("authorization") ?? "";
  const body = (await request.clone().json()) as { query: string };
  const key = auth.replace(/^Bearer /, "");
  if (![GOOD, OTHER_ACCOUNT_KEY, NO_METRICS].includes(key)) return undefined; // the sign-in token
  if (body.query.includes("query Account")) {
    return HttpResponse.json({
      data: { account: { ...OWNER, id: key === OTHER_ACCOUNT_KEY ? "someone_else" : OWNER.id } },
    });
  }
  if (body.query.includes("query Organizations")) {
    return HttpResponse.json({
      data: { account: { organizations: [{ id: "org_k", name: "Studio" }] } },
    });
  }
  if (key === NO_METRICS) {
    return HttpResponse.json({
      errors: [{ message: "Insufficient scope", extensions: { code: "FORBIDDEN" } }],
    });
  }
  return HttpResponse.json({
    data: { posts: { pageInfo: { hasNextPage: false, endCursor: null }, edges: [] } },
  });
});

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  server.resetHandlers(
    personalKeyHandler,
    ...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER),
  );
  cookie = (await signIn(app)).header();
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  userId = u?.id ?? "";
  await db.insert(schema.userPreferences).values({ userId, targetCountries: ["GB"] });
});

afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  await sql.end();
});

const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;

const put = (key: string) =>
  app.request("/api/integrations/buffer-key", {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ key }),
  });

describe("/api/integrations/buffer-key", () => {
  it("starts with no key", async () => {
    const res = await app.request("/api/integrations/buffer-key", { headers: { cookie } });
    expect(bufferKeyStatus.parse(await res.json())).toMatchObject({
      connected: false,
      last4: null,
    });
  });

  it("turns down keys for another account, keys that can't read results, and junk", async () => {
    const other = await put(OTHER_ACCOUNT_KEY);
    expect(other.status).toBe(400);
    expect(await errorOf(other)).toMatch(/different Buffer account/);
    const noMetrics = await put(NO_METRICS);
    expect(noMetrics.status).toBe(400);
    expect(await errorOf(noMetrics)).toMatch(/can't read post results/);
    const bad = await put("nope");
    expect(bad.status).toBe(400);
    const unknown = await put("personal-key-unknown-0000");
    expect(unknown.status).toBe(400);
    expect(await errorOf(unknown)).toMatch(/didn't accept this key/);
    expect(
      await db.select().from(schema.bufferApiKeys).where(eq(schema.bufferApiKeys.userId, userId)),
    ).toEqual([]);
  });

  it("saves a working key encrypted, shows its last four, and syncs", async () => {
    syncs.length = 0;
    const res = await put(` ${GOOD} `);
    expect(res.status).toBe(200);
    expect(bufferKeyStatus.parse(await res.json())).toMatchObject({
      connected: true,
      last4: "1234",
      error: null,
    });
    const [row] = await db
      .select()
      .from(schema.bufferApiKeys)
      .where(eq(schema.bufferApiKeys.userId, userId));
    expect(row?.encryptedKey).not.toContain(GOOD);
    expect(await symmetricDecrypt({ key: TEST_SECRET, data: row?.encryptedKey ?? "" })).toBe(GOOD);
    expect(syncs).toHaveLength(1);
  });

  it("removes the key", async () => {
    const res = await app.request("/api/integrations/buffer-key", {
      method: "DELETE",
      headers: { cookie },
    });
    expect(bufferKeyStatus.parse(await res.json()).connected).toBe(false);
  });
});

describe("PUT /api/preferences/notices", () => {
  it("remembers a dismissed notice once, and refuses unknown ones", async () => {
    const dismiss = (notice: string) =>
      app.request("/api/preferences/notices", {
        method: "PUT",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ notice }),
      });
    await dismiss("buffer-api-key");
    const res = await dismiss("buffer-api-key");
    expect(preferencesResponse.parse(await res.json()).dismissedNotices).toEqual([
      "buffer-api-key",
    ]);
    expect((await dismiss("nope")).status).toBe(400);
  });
});
