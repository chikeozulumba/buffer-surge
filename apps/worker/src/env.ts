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
  // Paid keyword-interest vendor. Unset: the fake vendor's sample data.
  TRENDS_VENDOR_API_KEY: z.string().optional(),
  // X API app Bearer token (paid, billed per read). Unset: no X trends.
  X_BEARER_TOKEN: z.string().min(1).optional(),
  // Nightly pg_dump target (a volume). Unset: no backups (local dev, tests).
  BACKUP_DIR: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

export const loadEnv = () => parseEnv(envSchema);
