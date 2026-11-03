import { env } from "./env.ts";
import { redisConnection } from "./redis.ts";

const connection = redisConnection(env.REDIS_URL);
console.log(
  `worker started (redis ${String(connection && "host" in connection ? connection.host : "")})`,
);

// Queue consumers are registered per milestone (M2 buffer-sync, M3 trends, M4 metric-snapshot).
const workers: { close: () => Promise<void> }[] = [];

async function shutdown() {
  await Promise.all(workers.map((w) => w.close()));
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
setInterval(() => {}, 1 << 30);
