import { initSentry } from "./sentry.ts";

initSentry("api");

import { serve } from "@hono/node-server";
import { createDb } from "@surge/db";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { audienceApps, loadEnv } from "./env.ts";
import { onBufferConnected } from "./reconnect.ts";
import { createTrendsDeps } from "./trends-deps.ts";

const env = loadEnv();
const { db, sql } = createDb(env.DATABASE_URL);
const trends = createTrendsDeps(
  env.REDIS_URL,
  env.BULLMQ_PREFIX ? { prefix: env.BULLMQ_PREFIX } : {},
);
const app = createApp({
  auth: createAuth(db, env, { onBufferConnected: onBufferConnected(db, trends.requestSync) }),
  db,
  trends: trends.deps,
  refreshForecasts: trends.refreshForecasts,
  requestSync: trends.requestSync,
  claimManualSync: trends.claimManualSync,
  requestForecast: trends.requestForecast,
  forecastJobState: trends.forecastJobState,
  requestAlertCheck: trends.requestAlertCheck,
  emailWebhookSecret: env.EMAIL_WEBHOOK_SECRET ?? null,
  bufferKeySecret: env.BETTER_AUTH_SECRET,
  integrations: {
    apps: audienceApps(env),
    baseUrl: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    requestAudienceSync: trends.requestAudienceSync,
  },
});

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`api listening on http://localhost:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    void Promise.all([sql.end(), trends.close()]).finally(() => process.exit(0));
  });
}
