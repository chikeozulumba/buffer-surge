import { schema } from "@pulse/db";
import { eq } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BUFFER_AUTHORIZE_URL } from "./buffer-oauth.ts";
import {
  BUFFER_ACCOUNT,
  BUFFER_TOKENS,
  bufferHandlers,
  type TokenRequest,
} from "./fixtures/buffer.ts";
import { createTestApp, TEST_ORIGIN } from "./test-utils.ts";

const record = { tokenRequests: [] as TokenRequest[], graphql: [] as unknown[] };
const server = setupServer(...bufferHandlers(record));
const { app, db, sql } = createTestApp();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(async () => {
  record.tokenRequests.length = 0;
  record.graphql.length = 0;
  await db.delete(schema.user).where(eq(schema.user.email, BUFFER_ACCOUNT.email));
});
afterAll(async () => {
  server.close();
  await sql.end();
});

/** Cookie jar: merges Set-Cookie headers into a Cookie header value. */
function jar() {
  const cookies = new Map<string, string>();
  return {
    take(res: Response) {
      for (const c of res.headers.getSetCookie()) {
        const [pair = ""] = c.split(";");
        const i = pair.indexOf("=");
        const name = pair.slice(0, i);
        const value = pair.slice(i + 1);
        if (/max-age=0/i.test(c) || value === "") cookies.delete(name);
        else cookies.set(name, value);
      }
    },
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
  };
}

async function startSignIn(cookies: ReturnType<typeof jar>) {
  const res = await app.request("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json", origin: TEST_ORIGIN },
    body: JSON.stringify({ provider: "buffer", callbackURL: "/posts", errorCallbackURL: "/login" }),
  });
  expect(res.status).toBe(200);
  cookies.take(res);
  const { url } = (await res.json()) as { url: string };
  return new URL(url);
}

describe("api", () => {
  it("responds to health checks without a session", async () => {
    expect((await app.request("/api/health")).status).toBe(200);
  });

  it("rejects protected routes without a session", async () => {
    expect((await app.request("/api/me")).status).toBe(401);
  });

  it("has no email/password sign-up", async () => {
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: TEST_ORIGIN },
      body: JSON.stringify({ name: "A", email: "a@example.com", password: "password123" }),
    });
    expect(res.status).not.toBe(200);
  });
});

describe("Sign in with Buffer", () => {
  it("sends users to Buffer with read-only scopes and PKCE", async () => {
    const url = await startSignIn(jar());
    expect(`${url.origin}${url.pathname}`).toBe(BUFFER_AUTHORIZE_URL);
    const p = url.searchParams;
    expect(p.get("client_id")).toBe("pulse-test-client");
    expect(p.get("response_type")).toBe("code");
    expect(p.get("redirect_uri")).toBe(`${TEST_ORIGIN}/api/auth/callback/buffer`);
    expect(p.get("scope")?.split(" ").sort()).toEqual([
      "account:read",
      "offline_access",
      "posts:read",
    ]);
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("code_challenge")).toBeTruthy();
    expect(p.get("state")).toBeTruthy();
  });

  it("creates the user from the Buffer account, starts a session, and stores tokens encrypted", async () => {
    const cookies = jar();
    const authorize = await startSignIn(cookies);

    const callback = await app.request(
      `/api/auth/callback/buffer?code=valid-code&state=${authorize.searchParams.get("state")}`,
      { headers: { cookie: cookies.header() } },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/posts");
    cookies.take(callback);

    // PKCE verifier and client secret went to Buffer's token endpoint.
    const tokenReq = record.tokenRequests[0];
    expect(tokenReq).toMatchObject({
      grant_type: "authorization_code",
      code: "valid-code",
      client_id: "pulse-test-client",
      client_secret: "pulse-test-secret",
      redirect_uri: `${TEST_ORIGIN}/api/auth/callback/buffer`,
    });
    expect(tokenReq?.code_verifier).toBeTruthy();
    // Identity came from the read-only `account` query.
    expect(JSON.stringify(record.graphql[0])).toContain("account");
    expect(JSON.stringify(record.graphql[0])).not.toMatch(/mutation/i);

    const me = await app.request("/api/me", { headers: { cookie: cookies.header() } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ name: "Ada Lovelace", email: BUFFER_ACCOUNT.email });

    const [account] = await db
      .select()
      .from(schema.account)
      .innerJoin(schema.user, eq(schema.user.id, schema.account.userId))
      .where(eq(schema.user.email, BUFFER_ACCOUNT.email));
    expect(account?.account.providerId).toBe("buffer");
    expect(account?.account.accountId).toBe(BUFFER_ACCOUNT.id);
    expect(account?.account.password).toBeNull();
    expect(account?.account.accessToken).toBeTruthy();
    expect(account?.account.accessToken).not.toBe(BUFFER_TOKENS.access_token);
    expect(account?.account.refreshToken).not.toBe(BUFFER_TOKENS.refresh_token);
    expect(account?.account.scope).toContain("posts:read");

    // Signing in again reuses the same user.
    const again = jar();
    const auth2 = await startSignIn(again);
    const cb2 = await app.request(
      `/api/auth/callback/buffer?code=valid-code&state=${auth2.searchParams.get("state")}`,
      { headers: { cookie: again.header() } },
    );
    expect(cb2.status).toBe(302);
    const users = await db
      .select()
      .from(schema.user)
      .where(eq(schema.user.email, BUFFER_ACCOUNT.email));
    expect(users).toHaveLength(1);

    // Sign out ends the session.
    const out = await app.request("/api/auth/sign-out", {
      method: "POST",
      headers: {
        cookie: cookies.header(),
        origin: TEST_ORIGIN,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(out.status).toBe(200);
    cookies.take(out);
    expect((await app.request("/api/me", { headers: { cookie: cookies.header() } })).status).toBe(
      401,
    );
  });

  it("rejects a callback with a forged state", async () => {
    const cookies = jar();
    await startSignIn(cookies);
    const res = await app.request("/api/auth/callback/buffer?code=valid-code&state=forged", {
      headers: { cookie: cookies.header() },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(/error/);
    expect(record.tokenRequests).toHaveLength(0);
  });

  it("sends the user back to /login when Buffer rejects the code", async () => {
    const cookies = jar();
    const authorize = await startSignIn(cookies);
    const res = await app.request(
      `/api/auth/callback/buffer?code=bad-code&state=${authorize.searchParams.get("state")}`,
      { headers: { cookie: cookies.header() } },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(/^\/login\?error=/);
  });
});
