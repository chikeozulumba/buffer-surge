import { createDb } from "@surge/db";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";

export const TEST_ORIGIN = "https://localhost:5173";

export function createTestApp() {
  const { db, sql } = createDb(
    process.env.DATABASE_URL ?? "postgres://surge:surge@localhost:5432/surge",
  );
  const auth = createAuth(db, {
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-00",
    BETTER_AUTH_URL: TEST_ORIGIN,
    BUFFER_CLIENT_ID: "surge-test-client",
    BUFFER_CLIENT_SECRET: "surge-test-secret",
  });
  return { app: createApp({ auth, log: false }), db, sql, auth };
}
