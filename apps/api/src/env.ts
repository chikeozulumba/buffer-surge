import { parseEnv } from "@surge/shared";
import { z } from "zod";

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  // Buffer only redirects to HTTPS URIs, so this is https:// in dev too.
  BETTER_AUTH_URL: z.url(),
  BUFFER_CLIENT_ID: z
    .string()
    .min(1, "Register an app client in Buffer: Settings → API → App Clients"),
  BUFFER_CLIENT_SECRET: z.string().min(1),
  // Ask Buffer for insights:read at sign-in. Buffer doesn't let app clients
  // read post results (they need a personal API key, Settings → Integrations),
  // and asking for the scope makes Buffer refuse the sign-in, so it's off.
  BUFFER_INSIGHTS_SCOPE: z.enum(["on", "off"]).default("off"),
  // A separate BullMQ key prefix (the Playwright API server), so test jobs never
  // reach a worker running against the same Redis.
  BULLMQ_PREFIX: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
  // Audience insights (read-only), each off until its app is set up.
  // Instagram API with Unified Login: the Meta app's ID and secret (App settings → Basic)
  // and the login configuration's ID (Use cases → Instagram → API setup with Unified login).
  INSTAGRAM_APP_ID: z.string().min(1).optional(),
  INSTAGRAM_APP_SECRET: z.string().min(1).optional(),
  INSTAGRAM_CONFIG_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  // Resend's webhook signing secret (whsec_…), for alert email delivery status.
  EMAIL_WEBHOOK_SECRET: z.string().min(1).optional(),
});

export type Env = z.infer<typeof envSchema>;

export const loadEnv = () => parseEnv(envSchema);

/** The audience apps whose credentials are both set. */
export function audienceApps(env: Env) {
  return {
    ...(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET && env.INSTAGRAM_CONFIG_ID
      ? {
          instagram: {
            clientId: env.INSTAGRAM_APP_ID,
            clientSecret: env.INSTAGRAM_APP_SECRET,
            configId: env.INSTAGRAM_CONFIG_ID,
          },
        }
      : {}),
    ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { youtube: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {}),
  };
}
