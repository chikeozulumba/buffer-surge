import { parseEnv } from "@surge/shared";
import { z } from "zod";

export const envSchema = z.object({
  DATABASE_URL: z.url().default("postgres://surge:surge@localhost:5432/surge"),
  REDIS_URL: z.url().default("redis://localhost:6379"),
  // Buffer OAuth tokens are encrypted by Better Auth with this secret; the
  // worker decrypts them to read Buffer and re-encrypts refreshed ones.
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must match the api's"),
  BUFFER_CLIENT_ID: z.string().min(1),
  BUFFER_CLIENT_SECRET: z.string().min(1),
  // DataForSEO (keyword interest from Google Trends; paid per request).
  // Unset: the fake vendor's sample data.
  DATAFORSEO_LOGIN: z.string().min(1).optional(),
  DATAFORSEO_PASSWORD: z.string().min(1).optional(),
  // Most DataForSEO reads a day (UTC), across all users. Past it, keyword
  // interest shows as unavailable until midnight UTC.
  DATAFORSEO_DAILY_LIMIT: z.coerce.number().int().min(0).default(50),
  // X API app Bearer token (paid, billed per read). Unset: no X trends.
  X_BEARER_TOKEN: z.string().min(1).optional(),
  // YouTube Data API v3 key (free quota) for trending videos per country. Unset: no YouTube trends.
  YOUTUBE_API_KEY: z.string().min(1).optional(),
  // Extra news sources beside GDELT and Google News (keyless). Each is off until its key is set.
  // Guardian and NYT keys are free; NewsData.io, GNews and Event Registry bill beyond small free tiers.
  GUARDIAN_API_KEY: z.string().min(1).optional(),
  NYT_API_KEY: z.string().min(1).optional(),
  NEWSDATA_API_KEY: z.string().min(1).optional(),
  GNEWS_API_KEY: z.string().min(1).optional(),
  EVENT_REGISTRY_API_KEY: z.string().min(1).optional(),
  // Audience insights apps (read-only), as on the api. Unset: no audience syncs.
  INSTAGRAM_APP_ID: z.string().min(1).optional(),
  INSTAGRAM_APP_SECRET: z.string().min(1).optional(),
  INSTAGRAM_CONFIG_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  // Nightly pg_dump target (a volume). Unset: no backups (local dev, tests).
  BACKUP_DIR: z.string().optional(),
  // Alert emails (Resend). Without a key, alert emails are recorded as skipped.
  EMAIL_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(3).default("Forecast <alerts@postforecast.xyz>"),
  // The app's public origin, for links in alert messages.
  APP_URL: z.url().default("https://app.postforecast.xyz"),
});

export type Env = z.infer<typeof envSchema>;

export const loadEnv = () => parseEnv(envSchema);
