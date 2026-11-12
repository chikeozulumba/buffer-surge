import { z } from "zod";
import { USER_AGENT } from "./client.ts";

// Buffer OAuth 2.0 endpoints. https://developers.buffer.com/guides/authentication
export const BUFFER_AUTHORIZE_URL = "https://auth.buffer.com/auth";
export const BUFFER_TOKEN_URL = "https://auth.buffer.com/token";

// Read-only by design: Surge never writes to Buffer. offline_access returns a
// refresh token so the sync worker can keep reading after the hour-long
// access token expires.
// insights:read would cover posts' results, but Buffer doesn't let app clients
// ask for it (post metrics need a personal API key), so it stays off: see
// BUFFER_INSIGHTS_SCOPE. It is
// read-only too.
export const BUFFER_SCOPES = [
  "account:read",
  "posts:read",
  "insights:read",
  "offline_access",
] as const;

/** BUFFER_SCOPES without insights:read, for an app client that isn't allowed it yet. */
export const bufferScopes = ({ insights }: { insights: boolean }): string[] =>
  BUFFER_SCOPES.filter((s) => insights || s !== "insights:read");

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().int().positive().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

export type BufferTokens = {
  accessToken: string;
  /** Buffer refresh tokens are single-use: a new one comes back with every refresh. */
  refreshToken: string | undefined;
  accessTokenExpiresAt: Date | undefined;
  scope: string | undefined;
};

/** The refresh token was rejected (revoked, reused or expired): the user must sign in again. */
export class BufferReauthRequiredError extends Error {
  constructor(message = "Buffer rejected the refresh token; sign in with Buffer again") {
    super(message);
    this.name = "BufferReauthRequiredError";
  }
}

export class BufferTokenError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "BufferTokenError";
    this.status = status;
  }
}

/**
 * Exchange a refresh token for a new access + refresh token pair.
 *
 * Buffer refresh tokens are single-use and reusing one revokes the whole
 * grant, so never call this directly: go through the worker's serialized
 * token manager, which holds a per-account lock while it refreshes.
 */
export async function refreshBufferToken({
  refreshToken,
  clientId,
  clientSecret,
  fetch: f = fetch,
  now = () => new Date(),
  signal,
}: {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: () => Date;
  signal?: AbortSignal;
}): Promise<BufferTokens> {
  const res = await f(BUFFER_TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      "user-agent": USER_AGENT,
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
    ...(signal ? { signal } : {}),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = z.object({ error: z.string() }).safeParse(body);
    const code = error.success ? error.data.error : `HTTP ${res.status}`;
    if (code === "invalid_grant" || res.status === 401) {
      // Keep Buffer's own words (stored as the sync's last error) for diagnosing revoked grants.
      const detail = z.object({ error_description: z.string() }).safeParse(body);
      throw new BufferReauthRequiredError(
        `Buffer rejected the refresh token (${code}${detail.success ? `: ${detail.data.error_description.slice(0, 200)}` : ""}); sign in with Buffer again`,
      );
    }
    throw new BufferTokenError(`Buffer token refresh failed: ${code}`, res.status);
  }
  const t = tokenResponse.parse(body);
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    accessTokenExpiresAt: t.expires_in
      ? new Date(now().getTime() + t.expires_in * 1000)
      : undefined,
    scope: t.scope,
  };
}
