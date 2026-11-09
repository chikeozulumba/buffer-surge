import { readFile } from "node:fs/promises";
import { schema } from "@surge/db";
import { GOOGLE_TOKEN_URL, INSTAGRAM_GRAPH } from "@surge/sources";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { syncAudience } from "./audience-sync.ts";
import { cleanup, createConnection, createTestDb, TEST_SECRET } from "./test-utils.ts";

const { db, sql } = createTestDb();
const fx = JSON.parse(
  await readFile(
    new URL(
      "../../../packages/sources/src/fixtures/instagram-follower-demographics.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const apps = {
  instagram: { clientId: "ig", clientSecret: "ig-secret" },
  youtube: { clientId: "g", clientSecret: "g-secret" },
};
const NOW = new Date("2026-11-09T12:00:00Z");
const enc = (v: string) => symmetricEncrypt({ key: TEST_SECRET, data: v });

afterAll(async () => {
  await cleanup(db);
  await sql.end();
});

async function connect(
  platform: "instagram" | "youtube",
  { expiresAt, updatedAt }: { expiresAt: Date; updatedAt: Date },
) {
  const { userId } = await createConnection(db);
  const [row] = await db
    .insert(schema.audienceConnections)
    .values({
      userId,
      platform,
      externalId: "17841400000000000",
      accountName: platform === "instagram" ? "@studio" : "Studio",
      accessToken: await enc("old-access"),
      refreshToken: platform === "youtube" ? await enc("refresh") : null,
      expiresAt,
      updatedAt,
    })
    .returning();
  return row?.id ?? "";
}

describe("syncAudience", () => {
  it("renews an Instagram token near expiry, then stores the breakdown", async () => {
    const id = await connect("instagram", {
      expiresAt: new Date(NOW.getTime() + 3 * 86_400_000),
      updatedAt: new Date(NOW.getTime() - 50 * 86_400_000),
    });
    const urls: string[] = [];
    const f: typeof fetch = async (input) => {
      const url = new URL(String(input));
      urls.push(url.pathname);
      if (url.pathname === "/refresh_access_token") {
        return Response.json({
          access_token: "new-access",
          token_type: "bearer",
          expires_in: 5_184_000,
        });
      }
      expect(url.searchParams.get("access_token")).toBe("new-access");
      return Response.json(fx[url.searchParams.get("breakdown") ?? ""]);
    };
    const r = await syncAudience({ db, secret: TEST_SECRET, apps, fetch: f, now: () => NOW }, id);
    expect(r).toEqual({ status: "ok", platform: "instagram", countries: 4 });
    expect(urls[0]).toBe("/refresh_access_token");
    const [conn] = await db
      .select()
      .from(schema.audienceConnections)
      .where(eq(schema.audienceConnections.id, id));
    expect(conn).toMatchObject({ status: "ok", lastError: null });
    expect(await symmetricDecrypt({ key: TEST_SECRET, data: conn?.accessToken ?? "" })).toBe(
      "new-access",
    );
    const [snap] = await db
      .select()
      .from(schema.audienceSnapshots)
      .where(eq(schema.audienceSnapshots.connectionId, id));
    expect(snap?.countries[0]).toEqual({ key: "GB", share: 0.62 });
    expect(snap?.genders[0]).toEqual({ key: "female", share: 0.64 });
    expect(INSTAGRAM_GRAPH).toBe("https://graph.instagram.com");
  });

  it("explains an empty breakdown (under 100 followers) without failing", async () => {
    const id = await connect("instagram", {
      expiresAt: new Date(NOW.getTime() + 40 * 86_400_000),
      updatedAt: NOW,
    });
    const f: typeof fetch = async () => Response.json({ data: [] });
    const r = await syncAudience({ db, secret: TEST_SECRET, apps, fetch: f, now: () => NOW }, id);
    expect(r).toMatchObject({ status: "ok", countries: 0 });
    const [conn] = await db
      .select()
      .from(schema.audienceConnections)
      .where(eq(schema.audienceConnections.id, id));
    expect(conn?.lastError).toMatch(/100 followers/);
    const snaps = await db
      .select()
      .from(schema.audienceSnapshots)
      .where(eq(schema.audienceSnapshots.connectionId, id));
    expect(snaps).toHaveLength(0);
  });

  it("marks a revoked YouTube grant for reconnecting, without retrying", async () => {
    const id = await connect("youtube", {
      expiresAt: new Date(NOW.getTime() - 60_000),
      updatedAt: NOW,
    });
    const f: typeof fetch = async (input) => {
      expect(String(input)).toBe(GOOGLE_TOKEN_URL);
      return Response.json(
        { error: "invalid_grant", error_description: "Token has been expired or revoked." },
        { status: 400 },
      );
    };
    const r = await syncAudience({ db, secret: TEST_SECRET, apps, fetch: f, now: () => NOW }, id);
    expect(r).toEqual({ status: "reauth_required", platform: "youtube" });
    const [conn] = await db
      .select()
      .from(schema.audienceConnections)
      .where(eq(schema.audienceConnections.id, id));
    expect(conn?.status).toBe("reauth_required");
  });

  it("skips platforms whose app isn't set up on the worker", async () => {
    const id = await connect("youtube", { expiresAt: NOW, updatedAt: NOW });
    expect(await syncAudience({ db, secret: TEST_SECRET, apps: {} }, id)).toEqual({
      status: "skipped",
      reason: "not-configured",
    });
  });
});
