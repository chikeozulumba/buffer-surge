import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

// Audience insights, read-only, with each user's own OAuth grant.
//
// Instagram API with Unified Login (professional accounts, via the user's business portfolio):
//   https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started
//   https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights
// YouTube Analytics API (Google OAuth):
//   https://developers.google.com/youtube/analytics/reference/reports/query

export const META_DIALOG_URL = "https://www.facebook.com/dialog/oauth";
export const META_GRAPH = "https://graph.facebook.com";
export const META_GRAPH_VERSION = "v27.0";
/**
 * What Forecast reads. Unified Login takes permissions from the app's login
 * configuration (config_id), not the URL: add these there.
 */
export const INSTAGRAM_PERMISSIONS = ["instagram_basic", "instagram_manage_insights"];

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YOUTUBE_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
export const YOUTUBE_REPORTS_URL = "https://youtubeanalytics.googleapis.com/v2/reports";
export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  "https://www.googleapis.com/auth/youtube.readonly",
];

export type OAuthApp = { clientId: string; clientSecret: string };
/** A Meta app with a Unified Login configuration (Facebook Login for Business). */
export type MetaApp = OAuthApp & { configId: string };
export type Tokens = { accessToken: string; refreshToken: string | null; expiresAt: Date | null };
export type Share = { key: string; share: number };
export type Breakdown = {
  basis: "followers" | "views";
  countries: Share[];
  ages: Share[];
  genders: Share[];
};

/** Thrown when the user finished the Instagram login without sharing an account. */
export const NO_INSTAGRAM_ACCOUNT = "No Instagram professional account was shared";

export class AudienceError extends Error {
  readonly status: number | undefined;
  /** The grant is gone or lacks a permission: the user must connect again. */
  readonly reauth: boolean;
  /** What Forecast saw, for the logs (no tokens or account ids). */
  readonly detail: string | undefined;
  constructor(
    message: string,
    { status, reauth = false, detail }: { status?: number; reauth?: boolean; detail?: string } = {},
  ) {
    super(message);
    this.name = "AudienceError";
    this.status = status;
    this.reauth = reauth;
    this.detail = detail;
  }
}

type Fetch = typeof fetch;

async function json(res: Response, what: string): Promise<unknown> {
  if (res.ok) return res.json();
  let detail = "";
  try {
    const b = (await res.json()) as {
      error?: { message?: unknown; code?: unknown; type?: unknown } | string;
      error_description?: unknown;
      error_message?: unknown;
    };
    const e = b.error;
    detail =
      typeof e === "string"
        ? `: ${e}${typeof b.error_description === "string" ? ` (${b.error_description})` : ""}`
        : typeof e?.message === "string"
          ? `: ${typeof e.type === "string" ? `${e.type}: ` : ""}${e.message}`
          : typeof b.error_message === "string"
            ? `: ${b.error_message}`
            : "";
  } catch {}
  // 400 invalid_grant / 401 / 403 / OAuthException 190: the grant is no good any more.
  const reauth =
    res.status === 401 ||
    res.status === 403 ||
    /invalid_grant|OAuthException|expired|revoked|permission/i.test(detail);
  throw new AudienceError(`${what} responded ${res.status}${detail.slice(0, 200)}`, {
    status: res.status,
    reauth,
  });
}

/** Shares from counts, biggest first; zero totals give an empty list. */
export function toShares(counts: Map<string, number>): Share[] {
  const total = [...counts.values()].reduce((t, v) => t + v, 0);
  if (total <= 0) return [];
  return [...counts]
    .map(([key, v]) => ({ key, share: Math.round((v / total) * 10_000) / 10_000 }))
    .sort((a, b) => b.share - a.share);
}

// ── Instagram (Unified Login) ─────────────────────────────────────────

const graph = (path: string, params: Record<string, string>) =>
  `${META_GRAPH}/${META_GRAPH_VERSION}/${path}?${new URLSearchParams(params)}`;

export function instagramAuthorizeUrl(app: MetaApp, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: app.clientId,
    config_id: app.configId,
    redirect_uri: redirectUri,
    response_type: "code",
    state,
  });
  return `${META_DIALOG_URL}?${q}`;
}

const metaToken = z.object({ access_token: z.string().min(1), expires_in: z.number().optional() });
const debugToken = z.object({
  data: z.object({
    is_valid: z.boolean().optional(),
    /** Unix seconds; 0 means it doesn't expire. */
    expires_at: z.number().optional(),
  }),
});

/**
 * Code → Business Integration System User token (owned by the user's
 * business portfolio). Its expiry comes from Meta's token debugger: these
 * tokens may not expire, and Meta doesn't document a refresh for them, so
 * an expired one means connecting again.
 */
export async function instagramExchangeCode(
  app: MetaApp,
  redirectUri: string,
  code: string,
  { fetch: f = fetch, now = () => new Date() }: { fetch?: Fetch; now?: () => Date } = {},
): Promise<Tokens> {
  const t = metaToken.parse(
    await json(
      await f(
        graph("oauth/access_token", {
          client_id: app.clientId,
          client_secret: app.clientSecret,
          redirect_uri: redirectUri,
          code,
        }),
      ),
      "Meta token",
    ),
  );
  let expiresAt: Date | null = t.expires_in
    ? new Date(now().getTime() + t.expires_in * 1000)
    : null;
  try {
    const d = debugToken.parse(
      await json(
        await f(
          graph("debug_token", {
            input_token: t.access_token,
            access_token: `${app.clientId}|${app.clientSecret}`,
          }),
        ),
        "Meta token debugger",
      ),
    );
    if (d.data.expires_at !== undefined) {
      expiresAt = d.data.expires_at > 0 ? new Date(d.data.expires_at * 1000) : null;
    }
  } catch {
    // The debugger is only for the expiry; keep what the exchange said.
  }
  return { accessToken: t.access_token, refreshToken: null, expiresAt };
}

const metaMe = z.object({ id: z.string(), client_business_id: z.string().optional() });
const igAccounts = z.object({
  data: z.array(z.object({ id: z.string(), username: z.string().optional() })).default([]),
});

const tokenInfo = z.object({
  data: z.object({
    type: z.string().optional(),
    scopes: z.array(z.string()).default([]),
    granular_scopes: z
      .array(z.object({ scope: z.string(), target_ids: z.array(z.string()).optional() }))
      .default([]),
  }),
});
const igAccount = z.object({ id: z.string(), username: z.string().optional() });
const pagesWithInstagram = z.object({
  data: z.array(z.object({ instagram_business_account: igAccount.optional() })).default([]),
});

/** A Graph read that may not apply to this token: null instead of throwing. */
async function tryGraph<T extends z.ZodType>(
  f: Fetch,
  url: string,
  schema: T,
): Promise<z.infer<T> | null> {
  try {
    const res = await f(url);
    if (!res.ok) return null;
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The Instagram professional account the user shared (the first, if they
 * shared several), and the token's own app-scoped id (Meta's callbacks name it).
 *
 * Unified Login documents `me/assigned_instagram_accounts` (business
 * integration system user tokens). When that's empty, two other places
 * Meta lists them: the token's granular scopes (the account ids granted for
 * instagram_basic), and the Pages a user token manages.
 */
export async function instagramProfile(
  accessToken: string,
  { fetch: f = fetch, app }: { fetch?: Fetch; app?: OAuthApp } = {},
): Promise<{
  id: string;
  name: string;
  followers: number | null;
  scopedUserId: string;
  accountsShared: number;
}> {
  const me = metaMe.parse(
    await json(
      await f(graph("me", { fields: "id,client_business_id", access_token: accessToken })),
      "Meta profile",
    ),
  );
  const found = (accounts: z.infer<typeof igAccount>[]) => {
    const first = accounts[0];
    return first
      ? {
          id: first.id,
          name: first.username ? `@${first.username}` : `Instagram ${first.id}`,
          followers: null,
          scopedUserId: me.id,
          accountsShared: accounts.length,
        }
      : null;
  };

  const assigned = await tryGraph(
    f,
    graph("me/assigned_instagram_accounts", { fields: "id,username", access_token: accessToken }),
    igAccounts,
  );
  const viaAssigned = found(assigned?.data ?? []);
  if (viaAssigned) return viaAssigned;

  const info = app
    ? await tryGraph(
        f,
        graph("debug_token", {
          input_token: accessToken,
          access_token: `${app.clientId}|${app.clientSecret}`,
        }),
        tokenInfo,
      )
    : null;
  const granted = [
    ...new Set(
      (info?.data.granular_scopes ?? [])
        .filter((g) => g.scope.startsWith("instagram_"))
        .flatMap((g) => g.target_ids ?? []),
    ),
  ];
  const viaScopes: z.infer<typeof igAccount>[] = [];
  for (const id of granted) {
    const account = await tryGraph(
      f,
      graph(encodeURIComponent(id), { fields: "id,username", access_token: accessToken }),
      igAccount,
    );
    viaScopes.push(account ?? { id });
  }
  const viaGrant = found(viaScopes);
  if (viaGrant) return viaGrant;

  const pages = await tryGraph(
    f,
    graph("me/accounts", {
      fields: "instagram_business_account{id,username}",
      access_token: accessToken,
    }),
    pagesWithInstagram,
  );
  const viaPages = found(
    (pages?.data ?? []).flatMap((p) =>
      p.instagram_business_account ? [p.instagram_business_account] : [],
    ),
  );
  if (viaPages) return viaPages;

  throw new AudienceError(NO_INSTAGRAM_ACCOUNT, {
    detail: [
      `token type ${info?.data.type ?? "unknown"}`,
      `scopes ${info?.data.scopes.join(" ") || "unknown"}`,
      `granted instagram ids ${granted.length}`,
      `assigned ${assigned ? assigned.data.length : "unreadable"}`,
      `pages ${pages ? pages.data.length : "unreadable"}`,
      `business ${me.client_business_id ? "yes" : "no"}`,
    ].join(", "),
  });
}

const igInsights = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      total_value: z
        .object({
          breakdowns: z
            .array(
              z.object({
                dimension_keys: z.array(z.string()),
                results: z.array(
                  z.object({ dimension_values: z.array(z.string()), value: z.number() }),
                ),
              }),
            )
            .default([]),
        })
        .optional(),
    }),
  ),
});

/** Counts per value of one dimension from a follower_demographics response. */
export function parseInstagramDemographics(body: unknown, dimension: string): Map<string, number> {
  const out = new Map<string, number>();
  const r = igInsights.safeParse(body);
  if (!r.success) throw new AudienceError("Not an Instagram insights response");
  for (const metric of r.data.data) {
    for (const b of metric.total_value?.breakdowns ?? []) {
      const i = b.dimension_keys.indexOf(dimension);
      if (i < 0) continue;
      for (const row of b.results) {
        const key = row.dimension_values[i];
        if (key) out.set(key, (out.get(key) ?? 0) + row.value);
      }
    }
  }
  return out;
}

const IG_GENDER: Record<string, string> = { F: "female", M: "male", U: "unknown" };

/**
 * Followers by country, age and gender (last 90 days). Instagram doesn't
 * return these for accounts under 100 followers: the lists come back empty.
 */
export async function instagramAudience(
  userId: string,
  accessToken: string,
  { fetch: f = fetch }: { fetch?: Fetch } = {},
): Promise<Breakdown> {
  const get = async (breakdown: string) => {
    const q = new URLSearchParams({
      metric: "follower_demographics",
      period: "lifetime",
      metric_type: "total_value",
      breakdown,
      timeframe: "last_90_days",
      access_token: accessToken,
    });
    const url = `${META_GRAPH}/${META_GRAPH_VERSION}/${encodeURIComponent(userId)}/insights?${q}`;
    return parseInstagramDemographics(await json(await f(url), "Instagram insights"), breakdown);
  };
  const countries = await get("country");
  const ages = await get("age");
  const genders = new Map(
    [...(await get("gender"))].map(([k, v]) => [IG_GENDER[k] ?? k.toLowerCase(), v]),
  );
  return {
    basis: "followers",
    countries: toShares(countries),
    ages: toShares(ages),
    genders: toShares(genders),
  };
}

// ── YouTube ───────────────────────────────────────────────────────────

export function youtubeAuthorizeUrl(app: OAuthApp, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    // A refresh token, so the worker can sync daily.
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${GOOGLE_AUTHORIZE_URL}?${q}`;
}

const googleToken = z.object({
  access_token: z.string().min(1),
  expires_in: z.number(),
  refresh_token: z.string().optional(),
});

async function googleTokenRequest(
  f: Fetch,
  body: Record<string, string>,
  now: () => Date,
  what: string,
): Promise<Tokens> {
  const t = googleToken.parse(
    await json(
      await f(GOOGLE_TOKEN_URL, { method: "POST", body: new URLSearchParams(body) }),
      what,
    ),
  );
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? null,
    expiresAt: new Date(now().getTime() + t.expires_in * 1000),
  };
}

export function youtubeExchangeCode(
  app: OAuthApp,
  redirectUri: string,
  code: string,
  { fetch: f = fetch, now = () => new Date() }: { fetch?: Fetch; now?: () => Date } = {},
): Promise<Tokens> {
  return googleTokenRequest(
    f,
    {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code,
    },
    now,
    "Google token",
  );
}

/** Google keeps the refresh token; a refresh returns a new access token only. */
export async function youtubeRefresh(
  app: OAuthApp,
  refreshToken: string,
  { fetch: f = fetch, now = () => new Date() }: { fetch?: Fetch; now?: () => Date } = {},
): Promise<Tokens> {
  const t = await googleTokenRequest(
    f,
    {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    },
    now,
    "Google refresh",
  );
  return { ...t, refreshToken: t.refreshToken ?? refreshToken };
}

const ytChannels = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        snippet: z.object({ title: z.string() }),
        statistics: z.object({ subscriberCount: z.string().optional() }).optional(),
      }),
    )
    .default([]),
});

export async function youtubeProfile(
  accessToken: string,
  { fetch: f = fetch }: { fetch?: Fetch } = {},
): Promise<{ id: string; name: string; followers: number | null }> {
  const q = new URLSearchParams({ part: "snippet,statistics", mine: "true" });
  const body = ytChannels.parse(
    await json(
      await f(`${YOUTUBE_CHANNELS_URL}?${q}`, {
        headers: { authorization: `Bearer ${accessToken}` },
      }),
      "YouTube channels",
    ),
  );
  const ch = body.items[0];
  if (!ch) throw new AudienceError("This Google account has no YouTube channel");
  const subs = ch.statistics?.subscriberCount;
  return { id: ch.id, name: ch.snippet.title, followers: subs ? Number(subs) : null };
}

const ytReport = z.object({
  columnHeaders: z.array(z.object({ name: z.string() })),
  rows: z.array(z.array(z.union([z.string(), z.number()]))).optional(),
});

/** Rows of a YouTube Analytics report as objects keyed by column name. */
export function parseYoutubeReport(body: unknown): Record<string, string | number>[] {
  const r = ytReport.safeParse(body);
  if (!r.success) throw new AudienceError("Not a YouTube Analytics report");
  const names = r.data.columnHeaders.map((c) => c.name);
  return (r.data.rows ?? []).map((row) =>
    Object.fromEntries(names.map((n, i) => [n, row[i] ?? 0])),
  );
}

const YT_AGE: Record<string, string> = {
  "age13-17": "13-17",
  "age18-24": "18-24",
  "age25-34": "25-34",
  "age35-44": "35-44",
  "age45-54": "45-54",
  "age55-64": "55-64",
  "age65-": "65+",
};

/**
 * Views by country, and viewers by age and gender, over the last 90 days.
 * YouTube leaves out demographics for small channels: the lists come back empty.
 */
export async function youtubeAudience(
  accessToken: string,
  { fetch: f = fetch, now = () => new Date() }: { fetch?: Fetch; now?: () => Date } = {},
): Promise<Breakdown> {
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const end = now().getTime();
  const report = async (params: Record<string, string>) => {
    const q = new URLSearchParams({
      ids: "channel==MINE",
      startDate: day(end - 90 * 86_400_000),
      endDate: day(end),
      ...params,
    });
    return parseYoutubeReport(
      await json(
        await f(`${YOUTUBE_REPORTS_URL}?${q}`, {
          headers: { authorization: `Bearer ${accessToken}` },
        }),
        "YouTube Analytics",
      ),
    );
  };
  const byCountry = await report({
    metrics: "views",
    dimensions: "country",
    sort: "-views",
    maxResults: "50",
  });
  const demo = await report({ metrics: "viewerPercentage", dimensions: "ageGroup,gender" });
  const ages = new Map<string, number>();
  const genders = new Map<string, number>();
  for (const r of demo) {
    const pct = Number(r.viewerPercentage ?? 0);
    const age = YT_AGE[String(r.ageGroup)] ?? String(r.ageGroup);
    const gender = String(r.gender).replace("user_specified", "unknown");
    ages.set(age, (ages.get(age) ?? 0) + pct);
    genders.set(gender, (genders.get(gender) ?? 0) + pct);
  }
  return {
    basis: "views",
    countries: toShares(new Map(byCountry.map((r) => [String(r.country), Number(r.views ?? 0)]))),
    ages: toShares(ages),
    genders: toShares(genders),
  };
}

// ── Meta signed requests (deauthorize and data deletion callbacks) ────

/**
 * Verify and read a Meta `signed_request` ("<signature>.<payload>", both
 * base64url): the signature is HMAC-SHA256 of the payload with the app
 * secret. Returns the user id it names, or null if it doesn't verify.
 * https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
 */
export function parseSignedRequest(
  signedRequest: string,
  appSecret: string,
): { userId: string; issuedAt: number | null } | null {
  const [sig, payload, extra] = signedRequest.split(".");
  if (!sig || !payload || extra !== undefined) return null;
  const expected = createHmac("sha256", appSecret).update(payload).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const r = signedPayload.safeParse(data);
  if (!r.success || r.data.algorithm.toUpperCase() !== "HMAC-SHA256") return null;
  return { userId: String(r.data.user_id), issuedAt: r.data.issued_at ?? null };
}

const signedPayload = z.object({
  algorithm: z.string(),
  user_id: z.union([z.string().min(1), z.number()]),
  issued_at: z.number().optional(),
});
