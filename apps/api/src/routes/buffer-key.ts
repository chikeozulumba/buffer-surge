import { BufferApiError, createBufferClient } from "@surge/buffer-client";
import { type Db, schema } from "@surge/db";
import { type BufferKeyStatus, bufferKeyInput } from "@surge/shared";
import { symmetricEncrypt } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";
import type { RequestSync } from "./sync.ts";

const { bufferApiKeys, account } = schema;

/** Why a key was turned down, in the user's terms. */
export class KeyRejected extends Error {}

/**
 * Check a personal key against Buffer: it must belong to the Buffer account
 * the user signed in with, and be able to read post results. Read-only:
 * account, organizations and one page of sent posts' metrics.
 */
export async function verifyBufferKey(
  key: string,
  expectedAccountId: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  const client = createBufferClient({
    accessToken: key,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  try {
    const { account: who } = await client.query("account", {});
    if (who.id !== expectedAccountId) {
      throw new KeyRejected(
        "This key belongs to a different Buffer account than the one you signed in with.",
      );
    }
    const { account: orgs } = await client.query("organizations", {});
    const org = orgs.organizations[0];
    if (org) await client.query("sentPostMetrics", { organizationId: org.id, first: 1 });
  } catch (err) {
    if (err instanceof KeyRejected) throw err;
    if (err instanceof BufferApiError) {
      if (err.isUnauthorized)
        throw new KeyRejected("Buffer didn't accept this key. Check it and try again.");
      if (err.isRateLimited)
        throw new KeyRejected("Buffer is busy right now. Try again in a few minutes.");
      throw new KeyRejected(
        "This key can't read post results in Buffer. Create a new personal key and try again.",
      );
    }
    throw err;
  }
}

/** Settings → Integrations: the user's own Buffer API key, for post results. */
export function bufferKeyRoutes(
  db: Db,
  {
    secret,
    requestSync,
    fetch: fetchImpl,
  }: { secret: string; requestSync: RequestSync; fetch?: typeof fetch },
  now: () => Date = () => new Date(),
) {
  const app = new Hono<AppEnv>();

  const status = async (userId: string): Promise<BufferKeyStatus> => {
    const [row] = await db.select().from(bufferApiKeys).where(eq(bufferApiKeys.userId, userId));
    return {
      connected: !!row,
      last4: row?.last4 ?? null,
      verifiedAt: row?.verifiedAt.toISOString() ?? null,
      error: row?.lastError ?? null,
    };
  };

  app.get("/integrations/buffer-key", async (c) => c.json(await status(c.var.user.id)));

  app.put("/integrations/buffer-key", async (c) => {
    const parsed = bufferKeyInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Enter your Buffer API key" }, 400);
    }
    const userId = c.var.user.id;
    const [connection] = await db
      .select({ id: account.id, accountId: account.accountId })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, "buffer")));
    if (!connection) return c.json({ error: "Sign in with Buffer first." }, 409);

    const key = parsed.data.key;
    try {
      await verifyBufferKey(key, connection.accountId, fetchImpl);
    } catch (err) {
      if (err instanceof KeyRejected) return c.json({ error: err.message }, 400);
      throw err;
    }
    const values = {
      encryptedKey: await symmetricEncrypt({ key: secret, data: key }),
      last4: key.slice(-4),
      bufferAccountId: connection.accountId,
      verifiedAt: now(),
      lastError: null,
      lastErrorAt: null,
      updatedAt: now(),
    };
    await db
      .insert(bufferApiKeys)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: bufferApiKeys.userId, set: values });
    // Read results now rather than at the next scheduled sync.
    await requestSync(connection.id, `buffer-key-${connection.id}-${now().getTime()}`);
    return c.json(await status(userId));
  });

  app.delete("/integrations/buffer-key", async (c) => {
    await db.delete(bufferApiKeys).where(eq(bufferApiKeys.userId, c.var.user.id));
    return c.json(await status(c.var.user.id));
  });

  return app;
}
