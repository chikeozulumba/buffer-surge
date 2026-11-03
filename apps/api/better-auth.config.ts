// Used only by `npx @better-auth/cli generate` to emit the Drizzle auth schema.
import { createDb } from "@surge/db";
import { createAuth } from "./src/auth.ts";

const { db } = createDb(process.env.DATABASE_URL ?? "postgres://surge:surge@localhost:5432/surge");

export const auth = createAuth(db, {
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "https://localhost:5173",
  BUFFER_CLIENT_ID: "x",
  BUFFER_CLIENT_SECRET: "x",
});
