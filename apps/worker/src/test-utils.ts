import { randomUUID } from "node:crypto";
import { createDb, schema } from "@surge/db";
import { symmetricEncrypt } from "better-auth/crypto";
import { like } from "drizzle-orm";

export const TEST_SECRET = "test-secret-test-secret-test-secret-00";
export const TEST_CLIENT = { clientId: "surge-test-client", clientSecret: "surge-test-secret" };
// Per test file (vitest isolates modules per file), so one file's cleanup never removes another's users.
const EMAIL_DOMAIN = `${randomUUID().slice(0, 8)}.worker-test.surge.dev`;

export function createTestDb() {
  return createDb(process.env.DATABASE_URL ?? "postgres://surge:surge@localhost:5432/surge");
}

type TestDb = ReturnType<typeof createTestDb>["db"];

/** A Surge user with a Buffer connection, tokens encrypted the way Better Auth stores them. */
export async function createConnection(
  db: TestDb,
  {
    accessToken = "at-0",
    refreshToken = "rt-0",
    expiresAt = new Date(Date.now() + 3600_000),
    metricsBackfilledAt = new Date(),
    scope = "account:read,posts:read,insights:read,offline_access",
  }: {
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: Date | null;
    /** When older posts' results were last read; null makes the next sync read them. */
    metricsBackfilledAt?: Date | null;
    /** The grant's scopes, as Better Auth stores them. */
    scope?: string;
  } = {},
) {
  const userId = randomUUID();
  const accountId = randomUUID().replaceAll("-", "");
  await db.insert(schema.user).values({
    id: userId,
    name: "Ada Lovelace",
    email: `${userId}@${EMAIL_DOMAIN}`,
  });
  await db.insert(schema.account).values({
    id: accountId,
    accountId: `buffer-${userId}`,
    providerId: "buffer",
    userId,
    accessToken: await symmetricEncrypt({ key: TEST_SECRET, data: accessToken }),
    refreshToken: await symmetricEncrypt({ key: TEST_SECRET, data: refreshToken }),
    accessTokenExpiresAt: expiresAt,
    scope,
    updatedAt: new Date(),
  });
  if (metricsBackfilledAt) {
    await db.insert(schema.bufferSyncState).values({ accountId, userId, metricsBackfilledAt });
  }
  return { userId, accountId };
}

/** Remove every user the worker tests created (cascades to their posts). */
export async function cleanup(db: TestDb) {
  await db.delete(schema.user).where(like(schema.user.email, `%@${EMAIL_DOMAIN}`));
}
