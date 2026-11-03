import { refreshBufferToken } from "@surge/buffer-client";
import type { Db } from "@surge/db";
import { schema } from "@surge/db";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

/** Refresh this long before Buffer's access token (about an hour) expires. */
export const REFRESH_SKEW_MS = 5 * 60 * 1000;

export class BufferConnectionMissingError extends Error {
  constructor(accountId: string) {
    super(`No Buffer connection ${accountId}`);
    this.name = "BufferConnectionMissingError";
  }
}

export type TokenManagerOptions = {
  db: Db;
  /** BETTER_AUTH_SECRET: Better Auth encrypts OAuth tokens with it (account.encryptOAuthTokens). */
  secret: string;
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: () => Date;
};

/**
 * The single place Surge refreshes Buffer tokens.
 *
 * Buffer refresh tokens are single-use and reusing one revokes the grant, so
 * refreshes are serialized per account twice over:
 *  - in process, concurrent callers for one account share one promise;
 *  - across processes, the refresh runs inside a transaction holding
 *    `SELECT … FOR UPDATE` on the account row, and re-reads the row once it
 *    has the lock, so a second worker sees the first worker's new tokens and
 *    never sends the spent refresh token.
 */
export function createTokenManager(opts: TokenManagerOptions) {
  const { db, secret, now = () => new Date() } = opts;
  const inflight = new Map<string, Promise<string>>();

  const decrypt = (value: string) => symmetricDecrypt({ key: secret, data: value });
  const encrypt = (value: string) => symmetricEncrypt({ key: secret, data: value });

  const fresh = (expiresAt: Date | null) =>
    // Unknown expiry: use the token, and let a 401 force a refresh.
    !expiresAt || expiresAt.getTime() - REFRESH_SKEW_MS > now().getTime();

  async function refreshLocked(accountId: string, staleAccessToken?: string): Promise<string> {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.account)
        .where(and(eq(schema.account.id, accountId), eq(schema.account.providerId, "buffer")))
        .for("update");
      if (!row) throw new BufferConnectionMissingError(accountId);

      // Someone refreshed (or the user signed in again) while we waited.
      if (row.accessToken) {
        const current = await decrypt(row.accessToken);
        const replaced = staleAccessToken !== undefined && current !== staleAccessToken;
        if (replaced || (staleAccessToken === undefined && fresh(row.accessTokenExpiresAt))) {
          return current;
        }
      }
      if (!row.refreshToken) throw new Error(`Buffer connection ${accountId} has no refresh token`);

      const tokens = await refreshBufferToken({
        refreshToken: await decrypt(row.refreshToken),
        clientId: opts.clientId,
        clientSecret: opts.clientSecret,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        now,
        signal: AbortSignal.timeout(15_000),
      });

      // Write the new pair before anything else can fail: the old refresh
      // token is already spent.
      await tx
        .update(schema.account)
        .set({
          accessToken: await encrypt(tokens.accessToken),
          // Buffer rotates refresh tokens; keep the old one only if none came back.
          ...(tokens.refreshToken ? { refreshToken: await encrypt(tokens.refreshToken) } : {}),
          accessTokenExpiresAt: tokens.accessTokenExpiresAt ?? null,
          ...(tokens.scope ? { scope: tokens.scope } : {}),
          updatedAt: now(),
        })
        .where(eq(schema.account.id, accountId));
      return tokens.accessToken;
    });
  }

  function serialized(accountId: string, run: () => Promise<string>): Promise<string> {
    const pending = inflight.get(accountId);
    if (pending) return pending;
    const p = run().finally(() => inflight.delete(accountId));
    inflight.set(accountId, p);
    return p;
  }

  return {
    /** A usable access token, refreshed first if it expires within REFRESH_SKEW_MS. */
    async getAccessToken(accountId: string): Promise<string> {
      const [row] = await db
        .select({
          accessToken: schema.account.accessToken,
          accessTokenExpiresAt: schema.account.accessTokenExpiresAt,
        })
        .from(schema.account)
        .where(and(eq(schema.account.id, accountId), eq(schema.account.providerId, "buffer")));
      if (!row) throw new BufferConnectionMissingError(accountId);
      if (row.accessToken && fresh(row.accessTokenExpiresAt)) return decrypt(row.accessToken);
      return serialized(accountId, () => refreshLocked(accountId));
    },

    /** Buffer rejected `rejectedAccessToken`: refresh unless someone already replaced it. */
    forceRefresh(accountId: string, rejectedAccessToken: string): Promise<string> {
      return serialized(accountId, () => refreshLocked(accountId, rejectedAccessToken));
    },
  };
}

export type TokenManager = ReturnType<typeof createTokenManager>;
