import {
  BUFFER_AUTHORIZE_URL,
  BUFFER_SCOPES,
  BUFFER_TOKEN_URL,
  bufferScopes,
  createBufferClient,
  USER_AGENT,
} from "@surge/buffer-client";
import type { GenericOAuthConfig } from "better-auth/plugins/generic-oauth";

// Buffer OAuth 2.0 (authorization code + PKCE). Endpoints and the read-only
// scopes live in @surge/buffer-client, shared with the worker's token refresh.
export { BUFFER_AUTHORIZE_URL, BUFFER_SCOPES, BUFFER_TOKEN_URL };

export function bufferProvider(opts: {
  clientId: string;
  clientSecret: string;
  /** Ask for insights:read (posts' results). Buffer refuses the whole sign-in
   * with invalid_scope if the app client isn't allowed it. Default false. */
  insights?: boolean;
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
    // Sent with the code-for-token exchange; Buffer asks requests to identify the app.
    authorizationHeaders: { "user-agent": USER_AGENT },
    scopes: bufferScopes({ insights: opts.insights ?? false }),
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
