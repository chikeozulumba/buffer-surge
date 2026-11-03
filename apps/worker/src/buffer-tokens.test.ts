import { BufferReauthRequiredError } from "@surge/buffer-client";
import { schema } from "@surge/db";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTokenManager } from "./buffer-tokens.ts";
import { createFakeBuffer, type FakeBuffer } from "./fixtures/buffer.ts";
import { cleanup, createConnection, createTestDb, TEST_CLIENT, TEST_SECRET } from "./test-utils.ts";

const server = setupServer();
const { db, sql } = createTestDb();
let buffer: FakeBuffer;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  buffer = createFakeBuffer();
  server.resetHandlers(...buffer.handlers);
});
afterAll(async () => {
  server.close();
  await cleanup(db);
  await sql.end();
});

const manager = () => createTokenManager({ db, secret: TEST_SECRET, ...TEST_CLIENT });
const expired = new Date(Date.now() - 60_000);

async function storedTokens(accountId: string) {
  const [row] = await db.select().from(schema.account).where(eq(schema.account.id, accountId));
  if (!row?.accessToken || !row.refreshToken) throw new Error("tokens missing");
  return {
    raw: row,
    accessToken: await symmetricDecrypt({ key: TEST_SECRET, data: row.accessToken }),
    refreshToken: await symmetricDecrypt({ key: TEST_SECRET, data: row.refreshToken }),
  };
}

describe("token manager", () => {
  it("uses the stored access token while it is fresh", async () => {
    const { accountId } = await createConnection(db);
    expect(await manager().getAccessToken(accountId)).toBe("at-0");
    expect(buffer.state.tokenRequests).toHaveLength(0);
  });

  it("refreshes an expiring token and stores the rotated pair encrypted", async () => {
    const { accountId } = await createConnection(db, { expiresAt: new Date(Date.now() + 60_000) });
    expect(await manager().getAccessToken(accountId)).toBe("at-1");

    expect(buffer.state.tokenRequests).toEqual([
      {
        grant_type: "refresh_token",
        refresh_token: "rt-0",
        client_id: TEST_CLIENT.clientId,
        client_secret: TEST_CLIENT.clientSecret,
      },
    ]);
    const stored = await storedTokens(accountId);
    expect(stored).toMatchObject({ accessToken: "at-1", refreshToken: "rt-1" });
    expect(stored.raw.accessToken).not.toContain("at-1");
    expect(stored.raw.accessTokenExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 3000_000);
  });

  it("serializes concurrent refreshes across processes: one token request, no revoked grant", async () => {
    const { accountId } = await createConnection(db, { expiresAt: expired });
    // Long enough that, without the row lock, both processes would send rt-0 (and revoke the grant).
    buffer.state.tokenDelayMs = 300;
    // Two managers stand in for two worker processes; each also has concurrent callers.
    const [a, b] = [manager(), manager()];
    const results = await Promise.all([
      a.getAccessToken(accountId),
      a.getAccessToken(accountId),
      b.getAccessToken(accountId),
      b.getAccessToken(accountId),
      b.getAccessToken(accountId),
    ]);

    expect(buffer.state.tokenRequests).toHaveLength(1);
    expect(buffer.state.revoked).toBe(false);
    expect(new Set(results)).toEqual(new Set(["at-1"]));
    expect(await storedTokens(accountId)).toMatchObject({ refreshToken: "rt-1" });
  });

  it("forceRefresh skips the refresh when another process already replaced the rejected token", async () => {
    const { accountId } = await createConnection(db, { expiresAt: expired });
    const first = await manager().getAccessToken(accountId); // at-1, rotates rt-0 → rt-1
    expect(await manager().forceRefresh(accountId, "at-0")).toBe(first);
    expect(buffer.state.tokenRequests).toHaveLength(1);

    expect(await manager().forceRefresh(accountId, first)).toBe("at-2");
    expect(buffer.state.tokenRequests).toHaveLength(2);
  });

  it("reports a revoked grant as reauth-required", async () => {
    const { accountId } = await createConnection(db, {
      expiresAt: expired,
      refreshToken: "rt-spent",
    });
    await expect(manager().getAccessToken(accountId)).rejects.toThrow(BufferReauthRequiredError);
  });
});
