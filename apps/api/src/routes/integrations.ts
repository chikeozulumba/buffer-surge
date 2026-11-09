import { randomBytes } from "node:crypto";
import { type Db, schema } from "@surge/db";
import {
  AUDIENCE_PLATFORMS,
  type AudiencePlatform,
  audiencePlatform,
  type IntegrationStatus,
} from "@surge/shared";
import {
  AudienceError,
  instagramAuthorizeUrl,
  instagramExchangeCode,
  instagramProfile,
  type MetaApp,
  NO_INSTAGRAM_ACCOUNT,
  type OAuthApp,
  type Tokens,
  youtubeAuthorizeUrl,
  youtubeExchangeCode,
  youtubeProfile,
} from "@surge/sources";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import type { AppEnv } from "../app.ts";

const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/**
 * Revoke a connection's grant at the platform, best effort, before its row is
 * deleted. Google: the refresh token is revoked. Instagram (Unified Login): the
 * token belongs to the user's business portfolio; deleting it stops Forecast
 * using it, and the user can remove the app in Business settings → Connected apps.
 */
export async function revokeAudience(
  row: { platform: string; refreshToken: string | null },
  secret: string,
  f: typeof fetch = fetch,
) {
  if (row.platform !== "youtube" || !row.refreshToken) return;
  try {
    const token = await symmetricDecrypt({ key: secret, data: row.refreshToken });
    await f(GOOGLE_REVOKE_URL, { method: "POST", body: new URLSearchParams({ token }) });
  } catch {}
}

/** Instagram: a Meta app with a Unified Login configuration. YouTube: a Google OAuth client. */
export type AudienceApps = { instagram?: MetaApp; youtube?: OAuthApp };
export type RequestAudienceSync = (connectionId: string) => Promise<void>;

const NOTE: Record<string, string> = {
  pending: "Reading your audience. This takes a minute.",
  reauth_required:
    "The connection stopped working. Connect again to keep your audience up to date.",
  error: "Couldn't read your audience last time. Forecast will try again tomorrow.",
};

/**
 * Connect a user's own Instagram (professional) or YouTube account,
 * read-only, for audience insights. Each platform is offered only when its
 * app credentials are set. The worker syncs the audience daily.
 */
export function integrationRoutes(
  db: Db,
  {
    apps,
    baseUrl,
    secret,
    requestAudienceSync = async () => {},
    fetch: f = fetch,
    now = () => new Date(),
  }: {
    apps: AudienceApps;
    /** The public web origin (BETTER_AUTH_URL): redirect URIs, and users land back on Settings → Integrations. */
    baseUrl: string;
    /** BETTER_AUTH_SECRET: signs the OAuth state cookie and encrypts tokens. */
    secret: string;
    requestAudienceSync?: RequestAudienceSync;
    fetch?: typeof fetch;
    now?: () => Date;
  },
) {
  const app = new Hono<AppEnv>();
  const origin = baseUrl.replace(/\/$/, "");
  const redirectUri = (p: AudiencePlatform) => `${origin}/api/integrations/${p}/callback`;
  const cookieName = (p: AudiencePlatform) => `forecast_oauth_${p}`;
  const back = (query: string) => `${origin}/settings/integrations?${query}`;

  app.get("/integrations", async (c) => {
    const rows = await db
      .select({
        platform: schema.audienceConnections.platform,
        accountName: schema.audienceConnections.accountName,
        status: schema.audienceConnections.status,
        lastSyncedAt: schema.audienceConnections.lastSyncedAt,
        lastError: schema.audienceConnections.lastError,
      })
      .from(schema.audienceConnections)
      .where(eq(schema.audienceConnections.userId, c.var.user.id));
    const byPlatform = new Map(rows.map((r) => [r.platform, r]));
    const integrations: IntegrationStatus[] = AUDIENCE_PLATFORMS.map((platform) => {
      const r = byPlatform.get(platform);
      const status =
        r?.status === "ok" || r?.status === "reauth_required" || r?.status === "error"
          ? r.status
          : r
            ? "pending"
            : null;
      return {
        platform,
        available: Boolean(apps[platform]),
        connected: Boolean(r),
        accountName: r?.accountName ?? null,
        status,
        lastSyncedAt: r?.lastSyncedAt?.toISOString() ?? null,
        // Not ok: why. Ok: the worker's note when there's no breakdown (e.g. under 100 followers).
        note: !status ? null : status !== "ok" ? (NOTE[status] ?? null) : (r?.lastError ?? null),
      };
    });
    return c.json({ integrations });
  });

  app.get("/integrations/:platform/connect", async (c) => {
    const p = audiencePlatform.safeParse(c.req.param("platform"));
    if (!p.success || !apps[p.data]) return c.json({ error: "not found" }, 404);
    const state = randomBytes(24).toString("base64url");
    await setSignedCookie(c, cookieName(p.data), `${c.var.user.id}.${state}`, secret, {
      httpOnly: true,
      secure: origin.startsWith("https://"),
      sameSite: "Lax",
      path: "/api/integrations",
      maxAge: 600,
    });
    const url =
      p.data === "instagram" && apps.instagram
        ? instagramAuthorizeUrl(apps.instagram, redirectUri(p.data), state)
        : youtubeAuthorizeUrl(apps.youtube as OAuthApp, redirectUri(p.data), state);
    return c.redirect(url, 302);
  });

  app.get("/integrations/:platform/callback", async (c) => {
    const p = audiencePlatform.safeParse(c.req.param("platform"));
    if (!p.success || !apps[p.data]) return c.json({ error: "not found" }, 404);
    const platform = p.data;
    const expected = await getSignedCookie(c, secret, cookieName(platform));
    deleteCookie(c, cookieName(platform), { path: "/api/integrations" });
    const { code, state, error } = c.req.query();
    // The state must be the one this user's browser was given: no login CSRF.
    if (!expected || !state || expected !== `${c.var.user.id}.${state}`) {
      return c.redirect(back(`integration=${platform}&error=state`), 302);
    }
    if (error || !code) return c.redirect(back(`integration=${platform}&error=denied`), 302);

    try {
      const redirect = redirectUri(platform);
      let tokens: Tokens;
      let profile: { id: string; name: string; scopedUserId?: string };
      if (platform === "instagram" && apps.instagram) {
        tokens = await instagramExchangeCode(apps.instagram, redirect, code, { fetch: f, now });
        profile = await instagramProfile(tokens.accessToken, { fetch: f, app: apps.instagram });
      } else {
        tokens = await youtubeExchangeCode(apps.youtube as OAuthApp, redirect, code, {
          fetch: f,
          now,
        });
        profile = await youtubeProfile(tokens.accessToken, { fetch: f });
        if (!tokens.refreshToken) throw new AudienceError("Google didn't return a refresh token");
      }
      const enc = (v: string) => symmetricEncrypt({ key: secret, data: v });
      const values = {
        externalId: profile.id,
        // Instagram: the token's app-scoped id, which Meta's callbacks may name.
        scopedUserId: profile.scopedUserId ?? null,
        accountName: profile.name,
        accessToken: await enc(tokens.accessToken),
        refreshToken: tokens.refreshToken ? await enc(tokens.refreshToken) : null,
        expiresAt: tokens.expiresAt,
        status: "pending",
        lastError: null,
        updatedAt: now(),
      };
      const [row] = await db
        .insert(schema.audienceConnections)
        .values({ userId: c.var.user.id, platform, ...values })
        .onConflictDoUpdate({
          target: [schema.audienceConnections.userId, schema.audienceConnections.platform],
          set: values,
        })
        .returning({ id: schema.audienceConnections.id });
      if (row) await requestAudienceSync(row.id);
      return c.redirect(back(`connected=${platform}`), 302);
    } catch (err) {
      const detail = err instanceof AudienceError && err.detail ? ` (${err.detail})` : "";
      console.error(
        `${platform} connect failed: ${err instanceof Error ? err.message : err}${detail}`,
      );
      const reason =
        err instanceof AudienceError && err.message === NO_INSTAGRAM_ACCOUNT
          ? "no-account"
          : "exchange";
      return c.redirect(back(`integration=${platform}&error=${reason}`), 302);
    }
  });

  app.delete("/integrations/:platform", async (c) => {
    const p = audiencePlatform.safeParse(c.req.param("platform"));
    if (!p.success) return c.json({ error: "not found" }, 404);
    const mine = and(
      eq(schema.audienceConnections.userId, c.var.user.id),
      eq(schema.audienceConnections.platform, p.data),
    );
    const [row] = await db.select().from(schema.audienceConnections).where(mine);
    if (row) await revokeAudience(row, secret, f);
    await db.delete(schema.audienceConnections).where(mine);
    return c.body(null, 204);
  });

  return app;
}
