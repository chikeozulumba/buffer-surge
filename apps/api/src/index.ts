import { serve } from "@hono/node-server";
import { createDb } from "@surge/db";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { loadEnv } from "./env.ts";

const env = loadEnv();
const { db, sql } = createDb(env.DATABASE_URL);
const app = createApp({ auth: createAuth(db, env), db });

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`api listening on http://localhost:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    void sql.end().finally(() => process.exit(0));
  });
}
