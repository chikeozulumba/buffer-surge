import { type Db, schema } from "@surge/db";
import { symmetricDecrypt } from "better-auth/crypto";
import { and, eq, isNull } from "drizzle-orm";

/**
 * Users' own Buffer API keys (saved by the api, encrypted with
 * BETTER_AUTH_SECRET): the sync reads post results with them.
 */
export function bufferKeyStore(db: Db, secret: string, now: () => Date = () => new Date()) {
  const k = schema.bufferApiKeys;
  return {
    /** The user's working key, or null (none, or Buffer turned it down). */
    async get(userId: string): Promise<string | null> {
      const [row] = await db
        .select({ encryptedKey: k.encryptedKey })
        .from(k)
        .where(and(eq(k.userId, userId), isNull(k.lastError)));
      return row ? symmetricDecrypt({ key: secret, data: row.encryptedKey }) : null;
    },
    async reject(userId: string, message: string): Promise<void> {
      await db
        .update(k)
        .set({ lastError: message, lastErrorAt: now(), updatedAt: now() })
        .where(eq(k.userId, userId));
    },
  };
}
