import { parseEnv } from "@surge/shared";
import { z } from "zod";

export const env = parseEnv(
  z.object({
    DATABASE_URL: z.string().url().default("postgres://surge:surge@localhost:5432/surge"),
    REDIS_URL: z.string().url().default("redis://localhost:6379"),
  }),
);
