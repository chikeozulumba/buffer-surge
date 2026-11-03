import { createDb } from "@pulse/db";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";

export const TEST_ORIGIN = "https://localhost:5173";

export function createTestApp() {
  const { db, sql } = createDb(
    process.env.DATABASE_URL ?? "postgres://pulse:pulse@localhost:5432/pulse",
  );
  const auth = createAuth(db, {
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-00",
    BETTER_AUTH_URL: TEST_ORIGIN,
    BUFFER_CLIENT_ID: "pulse-test-client",
    BUFFER_CLIENT_SECRET: "pulse-test-secret",
  });
  return { app: createApp({ auth, log: false }), db, sql, auth };
}
