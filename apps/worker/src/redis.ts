import { Redis, type RedisOptions } from "ioredis";

export function redisOptions(url: string): RedisOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    tls: u.protocol === "rediss:" ? {} : undefined,
    // Railway's private network (*.railway.internal) can be IPv6-only; 0 tries both.
    family: 0,
    // BullMQ workers block on Redis; they need unlimited retries per request.
    maxRetriesPerRequest: null,
  };
}

/**
 * A Redis client for BullMQ. BullMQ 6 doesn't bundle one, and under native
 * ESM it wants a constructed client rather than connection options. Share
 * one per process across Queues; each Worker duplicates it for its blocking
 * connection.
 */
export function createRedis(url: string): Redis {
  return new Redis(redisOptions(url));
}
