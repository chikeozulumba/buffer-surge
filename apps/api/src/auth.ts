import type { Db } from "@surge/db";
import * as schema from "@surge/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { bufferProvider } from "./buffer-oauth.ts";
import type { Env } from "./env.ts";

type AuthEnv = Pick<
  Env,
  "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL" | "BUFFER_CLIENT_ID" | "BUFFER_CLIENT_SECRET"
> &
  Partial<Pick<Env, "BUFFER_INSIGHTS_SCOPE">>;

export function createAuth(
  db: Db,
  env: AuthEnv,
  opts: {
    fetch?: typeof fetch;
    /** Called when a Buffer sign-in creates or rewrites the account row (see reconnect.ts). */
    onBufferConnected?: (accountId: string) => Promise<void>;
  } = {},
) {
  const connected = async (account: { id: string; providerId?: string }) => {
    if (account.providerId === "buffer") await opts.onBufferConnected?.(account.id);
  };
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.BETTER_AUTH_URL],
    database: drizzleAdapter(db, { provider: "pg", schema }),
    // "Sign in with Buffer" is the only way in: no email/password.
    // The first sign-in creates the Surge user; user.name is the Buffer name.
    account: {
      // Buffer access and refresh tokens are encrypted at rest.
      encryptOAuthTokens: true,
      accountLinking: { enabled: false },
    },
    // Sign-in writes the account row through Better Auth; the worker's own token
    // refreshes write it directly, so these fire only when the user signs in.
    databaseHooks: {
      account: {
        create: { after: connected },
        update: { after: connected },
      },
    },
    plugins: [
      genericOAuth({
        config: [
          bufferProvider({
            clientId: env.BUFFER_CLIENT_ID,
            clientSecret: env.BUFFER_CLIENT_SECRET,
            insights: env.BUFFER_INSIGHTS_SCOPE !== "off",
            ...(opts.fetch ? { fetch: opts.fetch } : {}),
          }),
        ],
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
