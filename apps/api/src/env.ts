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
  // A separate BullMQ key prefix (the Playwright API server), so test jobs never
  // reach a worker running against the same Redis.
  BULLMQ_PREFIX: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

export const loadEnv = () => parseEnv(envSchema);
