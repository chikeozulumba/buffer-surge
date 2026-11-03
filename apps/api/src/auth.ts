import type { Db } from "@pulse/db";
import * as schema from "@pulse/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Env } from "./env.ts";

export function createAuth(db: Db, env: Pick<Env, "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">) {
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.BETTER_AUTH_URL],
    database: drizzleAdapter(db, { provider: "pg", schema }),
    // Full name is stored in user.name. No social providers in release 1.
    emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 128 },
    // Password reset and email verification need an email provider: out of release 1.
  });
}

export type Auth = ReturnType<typeof createAuth>;
