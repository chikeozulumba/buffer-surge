import { type Db, schema } from "@surge/db";
import { POST_STATUS_GROUPS, type PreferencesResponse, preferencesUpdate } from "@surge/shared";
import { and, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";

/** Re-forecast posts after a change that affects every forecast (target countries). */
export type RefreshForecasts = (postIds: string[]) => Promise<void>;

const SENT_WINDOW_MS = 7 * 24 * 3_600_000;

export function preferencesRoutes(db: Db, refresh: RefreshForecasts, now = () => new Date()) {
  const app = new Hono<AppEnv>();
  const { userPreferences: prefs, posts } = schema;

  app.get("/preferences", async (c) => {
    const [row] = await db.select().from(prefs).where(eq(prefs.userId, c.var.user.id));
    const body: PreferencesResponse = {
      targetCountries: (row?.targetCountries as PreferencesResponse["targetCountries"]) ?? null,
    };
    return c.json(body);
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
    const body: PreferencesResponse = { targetCountries };
    return c.json(body);
  });

  return app;
}
