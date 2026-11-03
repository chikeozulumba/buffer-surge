import { createBufferClient } from "@surge/buffer-client";
import type { GenericOAuthConfig } from "better-auth/plugins/generic-oauth";

// Buffer OAuth 2.0 (authorization code + PKCE). https://developers.buffer.com/guides/authentication
export const BUFFER_AUTHORIZE_URL = "https://auth.buffer.com/auth";
export const BUFFER_TOKEN_URL = "https://auth.buffer.com/token";

// Read-only by design: Surge never writes to Buffer. offline_access returns a
// refresh token so the sync worker can keep reading after the hour-long
// access token expires.
export const BUFFER_SCOPES = ["account:read", "posts:read", "offline_access"] as const;

export function bufferProvider(opts: {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
}): GenericOAuthConfig<"buffer"> {
  return {
    providerId: "buffer",
    name: "Buffer",
    clientId: opts.clientId,
    clientSecret: opts.clientSecret,
    authorizationUrl: BUFFER_AUTHORIZE_URL,
    tokenUrl: BUFFER_TOKEN_URL,
    authentication: "post",
    scopes: [...BUFFER_SCOPES],
    pkce: true,
    prompt: "consent",
    // Keep name and avatar in step with Buffer on every sign-in.
    overrideUserInfo: true,
    // Buffer has no OpenID Connect userinfo endpoint; read the account with
    // the allow-listed `account` query instead.
    getUserInfo: async (tokens) => {
      if (!tokens.accessToken) return null;
      const client = createBufferClient({
        accessToken: tokens.accessToken,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      });
      const { account } = await client.query("account");
      return {
        id: account.id,
        email: account.email,
        name: account.name?.trim() || account.email.split("@")[0] || account.email,
        image: account.avatar ?? undefined,
        // Buffer doesn't say whether the address is verified.
        emailVerified: false,
      };
    },
  };
}
