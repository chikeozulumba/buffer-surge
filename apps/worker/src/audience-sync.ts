import { type Db, schema } from "@surge/db";
import {
  AudienceError,
  type Breakdown,
  instagramAudience,
  instagramRefresh,
  type OAuthApp,
  type Tokens,
  youtubeAudience,
  youtubeRefresh,
} from "@surge/sources";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";

export type AudienceApps = Partial<Record<"instagram" | "youtube", OAuthApp>>;

const DAY = 86_400_000;
/** Instagram's 60-day tokens are renewed when under a week is left (and at least a day old). */
const INSTAGRAM_RENEW_MS = 7 * DAY;
/** Google access tokens last an hour: refreshed when under 2 minutes are left. */
const GOOGLE_SKEW_MS = 2 * 60_000;

const EMPTY_NOTE: Record<string, string> = {
  instagram: "Instagram shares follower details once an account has 100 followers.",
  youtube:
    "YouTube hasn't reported viewer details for this channel yet; small channels may not get them.",
};

/**
 * Read one connection's audience (followers or viewers by country, age and
 * gender) and keep the latest as its snapshot. Expiring tokens are renewed
 * first. A revoked grant marks the connection for reconnecting instead of
 * retrying; other failures are retried by the queue.
 */
export async function syncAudience(
  {
    db,
    secret,
    apps,
    fetch: f,
    now = () => new Date(),
  }: { db: Db; secret: string; apps: AudienceApps; fetch?: typeof fetch; now?: () => Date },
  connectionId: string,
) {
  const c = schema.audienceConnections;
  const [row] = await db.select().from(c).where(eq(c.id, connectionId));
  if (!row) return { status: "skipped" as const, reason: "missing" };
  const platform = row.platform === "youtube" ? "youtube" : "instagram";
  const app = apps[platform];
  if (!app) return { status: "skipped" as const, reason: "not-configured" };
  const opts = { ...(f ? { fetch: f } : {}), now };
  const decrypt = (v: string) => symmetricDecrypt({ key: secret, data: v });
  const encrypt = (v: string) => symmetricEncrypt({ key: secret, data: v });

  try {
    let accessToken = await decrypt(row.accessToken);
    let renewed: Tokens | null = null;
    const left = row.expiresAt
      ? row.expiresAt.getTime() - now().getTime()
      : Number.POSITIVE_INFINITY;
    if (platform === "instagram") {
      const age = now().getTime() - row.updatedAt.getTime();
      if (left < INSTAGRAM_RENEW_MS && age >= DAY)
        renewed = await instagramRefresh(accessToken, opts);
    } else if (left < GOOGLE_SKEW_MS) {
      if (!row.refreshToken) throw new AudienceError("No refresh token", { reauth: true });
      renewed = await youtubeRefresh(app, await decrypt(row.refreshToken), opts);
    }
    if (renewed) {
      accessToken = renewed.accessToken;
      await db
        .update(c)
        .set({
          accessToken: await encrypt(renewed.accessToken),
          ...(renewed.refreshToken ? { refreshToken: await encrypt(renewed.refreshToken) } : {}),
          expiresAt: renewed.expiresAt,
          updatedAt: now(),
        })
        .where(eq(c.id, row.id));
    }

    const breakdown: Breakdown =
      platform === "instagram"
        ? await instagramAudience(row.externalId, accessToken, opts)
        : await youtubeAudience(accessToken, opts);
    const at = now();
    const empty = !breakdown.countries.length;
    if (!empty) {
      const s = schema.audienceSnapshots;
      const values = { ...breakdown, fetchedAt: at };
      await db
        .insert(s)
        .values({ connectionId: row.id, userId: row.userId, ...values })
        .onConflictDoUpdate({ target: s.connectionId, set: values });
    }
    await db
      .update(c)
      .set({
        status: "ok",
        lastError: empty ? (EMPTY_NOTE[platform] ?? null) : null,
        lastSyncedAt: at,
      })
      .where(eq(c.id, row.id));
    return { status: "ok" as const, platform, countries: breakdown.countries.length };
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 300) : String(err);
    const reauth = err instanceof AudienceError && err.reauth;
    await db
      .update(c)
      .set({ status: reauth ? "reauth_required" : "error", lastError: message })
      .where(eq(c.id, row.id));
    // A revoked grant won't come back by retrying.
    if (reauth) return { status: "reauth_required" as const, platform };
    throw err;
  }
}
