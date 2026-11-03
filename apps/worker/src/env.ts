import { parseEnv } from "@pulse/shared";
import { z } from "zod";

export const env = parseEnv(
  z.object({
    DATABASE_URL: z.string().url().default("postgres://pulse:pulse@localhost:5432/pulse"),
    REDIS_URL: z.string().url().default("redis://localhost:6379"),
  }),
);
