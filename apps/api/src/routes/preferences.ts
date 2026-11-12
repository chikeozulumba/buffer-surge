import { type Db, schema } from "@surge/db";
import {
  benchmarkSettings,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_RECHECK,
  NOTICES,
  type NoticeId,
  noticeDismissal,
  notificationSettings,
  POST_STATUS_GROUPS,
  type PreferencesResponse,
  preferencesUpdate,
  type RecheckSettings,
  recheckSettings,
  TOURS,
  type TourId,
  tourSeenUpdate,
} from "@surge/shared";
import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";

/** Re-forecast posts after a change that affects every forecast (target countries). */
export type RefreshForecasts = (postIds: string[]) => Promise<void>;

const SENT_WINDOW_MS = 7 * 24 * 3_600_000;

/** Queue a sync for a user's Buffer connection (re-queues pre-publish checks). */
export type SyncUser = (userId: string) => Promise<void>;

type PrefsRow = typeof schema.userPreferences.$inferSelect;

export function recheckOf(row: PrefsRow | undefined): RecheckSettings {
  if (!row) return DEFAULT_RECHECK;
  const parsed = recheckSettings.safeParse({
    enabled: row.recheckEnabled,
    leadMinutes: row.recheckLeadMinutes,
    dropAlertPct: row.recheckDropAlertPct,
  });
  return parsed.success ? parsed.data : DEFAULT_RECHECK;
}

export function preferencesRoutes(
  db: Db,
  refresh: RefreshForecasts,
  syncUser: SyncUser = async () => {},
  now = () => new Date(),
) {
  const app = new Hono<AppEnv>();
  const { userPreferences: prefs, posts } = schema;

  const respond = (row: PrefsRow | undefined): PreferencesResponse => ({
    targetCountries: (row?.targetCountries as PreferencesResponse["targetCountries"]) ?? null,
    recheck: recheckOf(row),
    toursSeen: (row?.toursSeen ?? []).filter((t): t is TourId =>
      (TOURS as readonly string[]).includes(t),
    ),
    dismissedNotices: (row?.dismissedNotices ?? []).filter((n): n is NoticeId =>
      (NOTICES as readonly string[]).includes(n),
    ),
    shareBenchmarks: row?.shareBenchmarks ?? false,
    notifications: row
      ? { alertEmails: row.alertEmails, quietStart: row.quietStart, quietEnd: row.quietEnd }
      : DEFAULT_NOTIFICATIONS,
  });

  // Re-make a post's default forecast (e.g. one made before trend fit existed).
  app.post("/posts/:id/forecast/refresh", async (c) => {
    const id = c.req.param("id");
    const [post] = await db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.id, id), eq(posts.userId, c.var.user.id), isNull(posts.deletedAt)))
      .catch(() => []);
    if (!post) return c.json({ error: "not found" }, 404);
    await refresh([post.id]);
    return c.json({ status: "queued" }, 202);
  });

  app.get("/preferences", async (c) => {
    const [row] = await db.select().from(prefs).where(eq(prefs.userId, c.var.user.id));
    return c.json(respond(row));
  });

  // A tour finished or dismissed (idempotent). Before countries are picked there's no row: 409.
  app.put("/preferences/tours", async (c) => {
    const parsed = tourSeenUpdate.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "unknown tour" }, 400);
    const { tour } = parsed.data;
    const [row] = await db
      .update(prefs)
      .set({
        toursSeen: sql`case when ${tour} = any(${prefs.toursSeen}) then ${prefs.toursSeen}
          else array_append(${prefs.toursSeen}, ${tour}) end`,
        updatedAt: now(),
      })
      .where(eq(prefs.userId, c.var.user.id))
      .returning();
    if (!row) return c.json({ error: "pick target countries first" }, 409);
    return c.json(respond(row));
  });

  // A notice dismissed (idempotent). Like tours, it needs the preferences row.
  app.put("/preferences/notices", async (c) => {
    const parsed = noticeDismissal.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "unknown notice" }, 400);
    const { notice } = parsed.data;
    const [row] = await db
      .update(prefs)
      .set({
        dismissedNotices: sql`case when ${notice} = any(${prefs.dismissedNotices}) then ${prefs.dismissedNotices}
          else array_append(${prefs.dismissedNotices}, ${notice}) end`,
        updatedAt: now(),
      })
      .where(eq(prefs.userId, c.var.user.id))
      .returning();
    if (!row) return c.json({ error: "pick target countries first" }, 409);
    return c.json(respond(row));
  });

  // Replay: forget every tour, so each starts again on its page.
  app.delete("/preferences/tours", async (c) => {
    const [row] = await db
      .update(prefs)
      .set({ toursSeen: [], updatedAt: now() })
      .where(eq(prefs.userId, c.var.user.id))
      .returning();
    return c.json(respond(row));
  });

  // Anonymised benchmarks: opt in or out of the pool (off by default).
  app.put("/preferences/benchmarks", async (c) => {
    const parsed = benchmarkSettings.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid" }, 400);
    const [row] = await db
      .update(prefs)
      .set({ shareBenchmarks: parsed.data.share, updatedAt: now() })
      .where(eq(prefs.userId, c.var.user.id))
      .returning();
    if (!row) return c.json({ error: "pick target countries first" }, 409);
    return c.json(respond(row));
  });

  // Alert notifications: email on/off and quiet hours.
  app.put("/preferences/notifications", async (c) => {
    const parsed = notificationSettings.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid" }, 400);
    const [row] = await db
      .update(prefs)
      .set({ ...parsed.data, updatedAt: now() })
      .where(eq(prefs.userId, c.var.user.id))
      .returning();
    if (!row) return c.json({ error: "pick target countries first" }, 409);
    return c.json(respond(row));
  });

  // The pre-publish check: on/off, how long before posting it runs, the drop it flags.
  app.put("/preferences/recheck", async (c) => {
    const parsed = recheckSettings.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid" }, 400);
    }
    const userId = c.var.user.id;
    const [before] = await db.select().from(prefs).where(eq(prefs.userId, userId));
    if (!before) return c.json({ error: "pick target countries first" }, 409);
    const next = parsed.data;
    const [row] = await db
      .update(prefs)
      .set({
        recheckEnabled: next.enabled,
        recheckLeadMinutes: next.leadMinutes,
        recheckDropAlertPct: next.dropAlertPct,
        updatedAt: new Date(),
      })
      .where(eq(prefs.userId, userId))
      .returning();
    const old = recheckOf(before);
    if (old.enabled !== next.enabled || old.leadMinutes !== next.leadMinutes) {
      // Re-queue checks for scheduled posts at the new lead (old jobs skip as stale).
      await db
        .update(posts)
        .set({ recheckScheduledFor: null })
        .where(
          and(eq(posts.userId, userId), inArray(posts.status, [...POST_STATUS_GROUPS.scheduled])),
        );
      await syncUser(userId);
    }
    return c.json(respond(row));
  });

  app.put("/preferences", async (c) => {
    const parsed = preferencesUpdate.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid" }, 400);
    }
    const userId = c.var.user.id;
    const { targetCountries } = parsed.data;
    const [before] = await db.select().from(prefs).where(eq(prefs.userId, userId));
    await db
      .insert(prefs)
      .values({ userId, targetCountries })
      .onConflictDoUpdate({
        target: prefs.userId,
        set: { targetCountries, updatedAt: new Date() },
      });

    // New countries change trend matching: re-forecast the posts that are still live.
    const changed =
      [...(before?.targetCountries ?? [])].sort().join() !== [...targetCountries].sort().join();
    if (changed) {
      const live = await db
        .select({ id: posts.id })
        .from(posts)
        .where(
          and(
            eq(posts.userId, userId),
            isNull(posts.deletedAt),
            or(
              inArray(posts.status, [...POST_STATUS_GROUPS.draft, ...POST_STATUS_GROUPS.scheduled]),
              gte(posts.sentAt, new Date(now().getTime() - SENT_WINDOW_MS)),
            ),
          ),
        );
      if (live.length) await refresh(live.map((p) => p.id));
    }
    const [row] = await db.select().from(prefs).where(eq(prefs.userId, userId));
    return c.json(respond(row));
  });

  return app;
}
