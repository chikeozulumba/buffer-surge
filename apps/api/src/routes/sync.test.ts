import { schema } from "@surge/db";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";
import { memoryManualSyncLedger } from "./sync.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_sync_owner", email: "owner@sync-test.surge.dev" };
const server = setupServer();
const requested: [string, string][] = [];
let capReached = false;
const ledger = memoryManualSyncLedger();
const { app, db, sql } = createTestApp({
  requestSync: async (connectionId, jobId) => {
    requested.push([connectionId, jobId]);
  },
  claimManualSync: async (...args) => !capReached && ledger(...args),
});
let cookie = "";

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  server.resetHandlers(...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER));
  cookie = (await signIn(app)).header();
  // The first sign-in queues a sync (see the reconnect test); start the manual tests clean.
  expect(requested.map(([, jobId]) => jobId.split("-")[0])).toEqual(["signin"]);
  requested.length = 0;
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  await sql.end();
});

const sync = (c = cookie) => app.request("/api/sync", { method: "POST", headers: { cookie: c } });

describe("POST /api/sync", () => {
  it("queues a manual sync for the user's Buffer connection, once per window", async () => {
    expect((await sync()).status).toBe(202);
    expect((await sync()).status).toBe(202);
    const [user] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
    const [account] = await db
      .select()
      .from(schema.account)
      .where(eq(schema.account.userId, user?.id ?? ""));
    expect(requested).toHaveLength(2);
    expect(requested[0]?.[0]).toBe(account?.id);
    expect(requested[0]?.[1]).toMatch(new RegExp(`^manual-${account?.id}-w\\d+$`));
    // Same window, same job id: BullMQ keeps one job.
    expect(requested[1]?.[1]).toBe(requested[0]?.[1]);
  });

  it("refuses once the day's manual syncs are used up", async () => {
    requested.length = 0;
    capReached = true;
    const res = await sync();
    capReached = false;
    expect(res.status).toBe(429);
    expect(requested).toEqual([]);
  });

  it("refuses while the Buffer grant needs reconnecting", async () => {
    const [user] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
    const [account] = await db
      .select()
      .from(schema.account)
      .where(eq(schema.account.userId, user?.id ?? ""));
    await db
      .insert(schema.bufferSyncState)
      .values({ accountId: account?.id ?? "", userId: user?.id ?? "", status: "reauth_required" })
      .onConflictDoUpdate({
        target: schema.bufferSyncState.accountId,
        set: { status: "reauth_required" },
      });
    expect((await sync()).status).toBe(409);
  });

  it("signing in again clears the reconnect state and syncs straight away", async () => {
    requested.length = 0;
    const [user] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
    const [account] = await db
      .select()
      .from(schema.account)
      .where(eq(schema.account.userId, user?.id ?? ""));
    const status = async () =>
      (await (await app.request("/api/sync-status", { headers: { cookie } })).json()) as {
        status: string;
      };
    expect((await status()).status).toBe("reauth_required");

    cookie = (await signIn(app)).header();

    expect((await status()).status).toBe("pending");
    expect(requested).toEqual([
      [account?.id, expect.stringMatching(new RegExp(`^signin-${account?.id}-m\\d+$`))],
    ]);
    expect((await sync()).status).toBe(202); // Sync now works again too
  });

  it("needs a session", async () => {
    expect((await sync("")).status).toBe(401);
  });
});

describe("memoryManualSyncLedger", () => {
  it("counts each window once and stops at the cap, per connection and day", async () => {
    const claim = memoryManualSyncLedger();
    expect(await claim("a", 1, 10, 2)).toBe(true);
    expect(await claim("a", 1, 10, 2)).toBe(true); // same window: joins the queued sync
    expect(await claim("a", 1, 11, 2)).toBe(true);
    expect(await claim("a", 1, 12, 2)).toBe(false);
    expect(await claim("a", 1, 11, 2)).toBe(true); // already counted
    expect(await claim("b", 1, 12, 2)).toBe(true); // another connection
    expect(await claim("a", 2, 13, 2)).toBe(true); // the next day
  });
});
