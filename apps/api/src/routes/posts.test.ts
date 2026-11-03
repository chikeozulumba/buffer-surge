import { schema } from "@surge/db";
import { channelsResponse, postDetail, postsResponse, syncStatusResponse } from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

// Distinct Buffer accounts from app.test.ts, so the files can run in parallel.
const OWNER = { ...BUFFER_ACCOUNT, id: "buf_posts_owner", email: "owner@posts-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_posts_other", email: "other@posts-test.surge.dev" };

const record = { tokenRequests: [], graphql: [] };
const server = setupServer();
const { app, db, sql } = createTestApp();

const at = (iso: string) => new Date(iso);
let cookie = "";
let otherCookie = "";
let ids: Record<string, string> = {};

async function userId(email: string) {
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, email));
  if (!u) throw new Error(`no user ${email}`);
  return u.id;
}

async function seed(ownerId: string) {
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId: ownerId,
      bufferChannelId: "ch_ig",
      organizationId: "org_1",
      name: "ada.studio",
      service: "instagram",
    })
    .returning();
  if (!channel) throw new Error("channel");
  const base = {
    userId: ownerId,
    channelId: channel.id,
    organizationId: "org_1",
    service: "instagram",
    contentHash: "h",
  };
  const rows = await db
    .insert(schema.posts)
    .values(
      [
        {
          ...base,
          bufferPostId: "d1",
          status: "draft",
          text: "Draft one",
          bufferCreatedAt: at("2026-11-01T09:00:00Z"),
        },
        {
          ...base,
          bufferPostId: "a1",
          status: "needs_approval",
          text: "Awaiting approval",
          bufferCreatedAt: at("2026-11-01T10:00:00Z"),
        },
        {
          ...base,
          bufferPostId: "s1",
          status: "scheduled",
          text: "Due later",
          dueAt: at("2026-11-06T09:00:00Z"),
          bufferCreatedAt: at("2026-10-30T09:00:00Z"),
        },
        {
          ...base,
          bufferPostId: "s2",
          status: "scheduled",
          text: "Due soon",
          dueAt: at("2026-11-05T09:00:00Z"),
          bufferCreatedAt: at("2026-10-30T10:00:00Z"),
          assets: [
            {
              type: "image",
              mimeType: "image/jpeg",
              source: "https://cdn/a.jpg",
              thumbnail: "https://cdn/a_t.jpg",
            },
          ],
        },
        {
          ...base,
          bufferPostId: "x1",
          status: "sent",
          text: "Sent one",
          dueAt: at("2026-11-02T09:00:00Z"),
          sentAt: at("2026-11-02T09:00:05Z"),
          bufferCreatedAt: at("2026-10-29T09:00:00Z"),
        },
        {
          ...base,
          bufferPostId: "e1",
          status: "error",
          text: "Failed",
          dueAt: at("2026-11-02T08:00:00Z"),
          bufferCreatedAt: at("2026-10-28T09:00:00Z"),
        },
        {
          ...base,
          bufferPostId: "gone",
          status: "draft",
          text: "Deleted in Buffer",
          bufferCreatedAt: at("2026-11-01T11:00:00Z"),
          deletedAt: at("2026-11-02T00:00:00Z"),
        },
      ].map((r) => ({ ...r, bufferUpdatedAt: r.bufferCreatedAt })),
    )
    .returning();
  ids = Object.fromEntries(rows.map((r) => [r.bufferPostId, r.id]));
  await db.insert(schema.postChanges).values({
    postId: ids.s2 ?? "",
    userId: ownerId,
    kind: "updated",
    changedFields: ["text"],
  });
}

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  await seed(await userId(OWNER.email));
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await sql.end();
});

const get = (path: string, c = cookie) => app.request(path, { headers: { cookie: c } });

describe("GET /api/posts", () => {
  it("lists the user's posts newest first, without deleted ones, with counts per tab", async () => {
    const res = await get("/api/posts");
    expect(res.status).toBe(200);
    const body = postsResponse.parse(await res.json());
    // Sort time: sent, else due, else created.
    expect(body.posts.map((p) => p.text)).toEqual([
      "Due later",
      "Due soon",
      "Sent one",
      "Failed",
      "Awaiting approval",
      "Draft one",
    ]);
    expect(body.counts).toEqual({ all: 6, draft: 2, scheduled: 2, sent: 1, error: 1 });
    expect(body.posts.find((p) => p.text === "Due soon")).toMatchObject({
      statusGroup: "scheduled",
      assetCount: 1,
      thumbnail: "https://cdn/a_t.jpg",
      channel: { name: "ada.studio", service: "instagram" },
    });
  });

  it("filters by status group; scheduled reads soonest first", async () => {
    const drafts = postsResponse.parse(await (await get("/api/posts?status=draft")).json());
    expect(drafts.posts.map((p) => p.status).sort()).toEqual(["draft", "needs_approval"]);

    const scheduled = postsResponse.parse(await (await get("/api/posts?status=scheduled")).json());
    expect(scheduled.posts.map((p) => p.text)).toEqual(["Due soon", "Due later"]);
  });

  it("pages with a cursor", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const qs = new URLSearchParams({ limit: "4", ...(cursor ? { cursor } : {}) });
      const page = postsResponse.parse(await (await get(`/api/posts?${qs}`)).json());
      seen.push(...page.posts.map((p) => p.text));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);

    expect((await get("/api/posts?cursor=nonsense")).status).toBe(400);
    expect((await get("/api/posts?status=published")).status).toBe(400);
  });

  it("never shows another user's posts", async () => {
    const body = postsResponse.parse(await (await get("/api/posts", otherCookie)).json());
    expect(body.posts).toEqual([]);
    expect(body.counts.all).toBe(0);
    expect((await get(`/api/posts/${ids.s2}`, otherCookie)).status).toBe(404);
  });

  it("requires a session", async () => {
    expect((await app.request("/api/posts")).status).toBe(401);
  });
});

describe("GET /api/posts/:id", () => {
  it("returns the post with assets, tags and its change history", async () => {
    const res = await get(`/api/posts/${ids.s2}`);
    expect(res.status).toBe(200);
    const body = postDetail.parse(await res.json());
    expect(body).toMatchObject({
      text: "Due soon",
      dueAt: "2026-11-05T09:00:00.000Z",
      assets: [{ mimeType: "image/jpeg" }],
      changes: [{ kind: "updated", changedFields: ["text"] }],
    });
    expect((await get("/api/posts/not-a-uuid")).status).toBe(404);
  });
});

describe("channels and sync status", () => {
  it("lists the user's channels", async () => {
    const body = channelsResponse.parse(await (await get("/api/channels")).json());
    expect(body.channels.map((c) => c.name)).toEqual(["ada.studio"]);
  });

  it("reports pending before the first sync, then the stored state", async () => {
    expect(syncStatusResponse.parse(await (await get("/api/sync-status")).json())).toEqual({
      status: "pending",
      lastSucceededAt: null,
      lastError: null,
    });
    const ownerId = await userId(OWNER.email);
    const [account] = await db
      .select()
      .from(schema.account)
      .where(eq(schema.account.userId, ownerId));
    await db.insert(schema.bufferSyncState).values({
      accountId: account?.id ?? "",
      userId: ownerId,
      status: "reauth_required",
      lastSucceededAt: at("2026-11-03T10:00:00Z"),
      lastError: "Buffer rejected the refresh token",
    });
    expect(syncStatusResponse.parse(await (await get("/api/sync-status")).json())).toEqual({
      status: "reauth_required",
      lastSucceededAt: "2026-11-03T10:00:00.000Z",
      lastError: null,
    });
  });
});
