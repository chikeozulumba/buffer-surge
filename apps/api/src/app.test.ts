import { afterAll, describe, expect, it } from "vitest";
import { createTestApp, TEST_ORIGIN, uniqueEmail } from "./test-utils.ts";

const { app, sql } = createTestApp();
afterAll(() => sql.end());

const json = (body: unknown, cookie?: string) => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    origin: TEST_ORIGIN,
    ...(cookie ? { cookie } : {}),
  },
  body: JSON.stringify(body),
});

const cookieFrom = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

describe("api", () => {
  it("responds to health checks without a session", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
  });

  it("rejects protected routes without a session", async () => {
    const res = await app.request("/api/me");
    expect(res.status).toBe(401);
  });

  it("signs up, reads /me, signs out and signs back in", async () => {
    const email = uniqueEmail();
    const signUp = await app.request(
      "/api/auth/sign-up/email",
      json({ name: "Ada Lovelace", email, password: "correct horse" }),
    );
    expect(signUp.status).toBe(200);
    const cookie = cookieFrom(signUp);

    const me = await app.request("/api/me", { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ name: "Ada Lovelace", email });

    const signOut = await app.request("/api/auth/sign-out", json({}, cookie));
    expect(signOut.status).toBe(200);
    expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(401);

    const bad = await app.request(
      "/api/auth/sign-in/email",
      json({ email, password: "wrong pass" }),
    );
    expect(bad.status).toBe(401);

    const signIn = await app.request(
      "/api/auth/sign-in/email",
      json({ email, password: "correct horse" }),
    );
    expect(signIn.status).toBe(200);
    const me2 = await app.request("/api/me", { headers: { cookie: cookieFrom(signIn) } });
    expect(me2.status).toBe(200);
  });

  it("enforces password length 8-128", async () => {
    const short = await app.request(
      "/api/auth/sign-up/email",
      json({ name: "A", email: uniqueEmail(), password: "short" }),
    );
    expect(short.status).toBe(400);
    const long = await app.request(
      "/api/auth/sign-up/email",
      json({ name: "A", email: uniqueEmail(), password: "x".repeat(129) }),
    );
    expect(long.status).toBe(400);
  });
});
