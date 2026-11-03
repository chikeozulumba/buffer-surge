import type { Db } from "@pulse/db";
import * as schema from "@pulse/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { bufferProvider } from "./buffer-oauth.ts";
import type { Env } from "./env.ts";

type AuthEnv = Pick<
  Env,
  "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL" | "BUFFER_CLIENT_ID" | "BUFFER_CLIENT_SECRET"
>;

export function createAuth(db: Db, env: AuthEnv, opts: { fetch?: typeof fetch } = {}) {
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.BETTER_AUTH_URL],
    database: drizzleAdapter(db, { provider: "pg", schema }),
    // "Sign in with Buffer" is the only way in: no email/password.
    // The first sign-in creates the Pulse user; user.name is the Buffer name.
    account: {
      // Buffer access and refresh tokens are encrypted at rest.
      encryptOAuthTokens: true,
      accountLinking: { enabled: false },
    },
    plugins: [
      genericOAuth({
        config: [
          bufferProvider({
            clientId: env.BUFFER_CLIENT_ID,
            clientSecret: env.BUFFER_CLIENT_SECRET,
            ...(opts.fetch ? { fetch: opts.fetch } : {}),
          }),
        ],
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
