import { type Db, schema } from "@surge/db";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { logger } from "hono/logger";
import type { Auth } from "./auth.ts";
import { accountRoutes } from "./routes/account.ts";
import { accuracyRoutes } from "./routes/accuracy.ts";
import { alertRoutes, type RequestAlertCheck } from "./routes/alerts.ts";
import { benchmarkRoutes } from "./routes/benchmarks.ts";
import { bufferKeyRoutes } from "./routes/buffer-key.ts";
import { captionRoutes } from "./routes/captions.ts";
import { compareRoutes } from "./routes/compare.ts";
import { countryRoutes } from "./routes/countries.ts";
import { emailWebhookRoutes } from "./routes/email-webhook.ts";
import { exportRoutes } from "./routes/exports.ts";
import { forecastRoutes } from "./routes/forecasts.ts";
import { integrationRoutes } from "./routes/integrations.ts";
import { metaCallbackRoutes } from "./routes/meta-callbacks.ts";
import { postChannelRoutes } from "./routes/post-channels.ts";
import { postsRoutes } from "./routes/posts.ts";
import { preferencesRoutes, type RefreshForecasts } from "./routes/preferences.ts";
import { type ForecastJobState, type RequestForecast, requestRoutes } from "./routes/requests.ts";
import {
  type ClaimManualSync,
  memoryManualSyncLedger,
  type RequestSync,
  syncRoutes,
} from "./routes/sync.ts";
import { type TrendsDeps, trendsRoutes } from "./routes/trends.ts";
import { captureError } from "./sentry.ts";

type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

export type AppEnv = {
  Variables: {
    user: Session["user"];
    session: Session["session"];
  };
};

export function createApp({
  auth,
  db,
  trends,
  refreshForecasts = async () => {},
  requestSync = async () => {},
  claimManualSync = memoryManualSyncLedger(),
  requestForecast = async () => {},
  forecastJobState = async () => null,
  requestAlertCheck = async () => {},
  emailWebhookSecret = null,
  integrations = null,
  bufferKeySecret = null,
  log = true,
}: {
  auth: Auth;
  db: Db;
  trends: TrendsDeps;
  refreshForecasts?: RefreshForecasts;
  requestSync?: RequestSync;
  claimManualSync?: ClaimManualSync;
  requestForecast?: RequestForecast;
  forecastJobState?: ForecastJobState;
  requestAlertCheck?: RequestAlertCheck;
  /** Resend's webhook secret; null leaves the delivery webhook out. */
  emailWebhookSecret?: string | null;
  /** Audience connections; null (tests, no secret) leaves the routes out. */
  integrations?: Parameters<typeof integrationRoutes>[1] | null;
  /** Encrypts users' Buffer API keys; null leaves the key routes out. */
  bufferKeySecret?: string | null;
  log?: boolean;
}) {
  const app = new Hono<AppEnv>().basePath("/api");
  // Paths only: query strings can carry OAuth codes and state (the Buffer callback).
  if (log) app.use(logger((line, ...rest) => console.log(line.replace(/\?\S*/, ""), ...rest)));

  // Unexpected errors: reported (no-op without SENTRY_DSN), and a plain 500 for the client.
  app.onError((err, c) => {
    if ("getResponse" in err && typeof err.getResponse === "function") {
      return err.getResponse() as Response; // HTTPException: an intended status
    }
    console.error(`${c.req.method} ${c.req.path} failed`, err);
    captureError(err, { method: c.req.method, path: c.req.path });
    return c.json({ error: "internal error" }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true }));

  app.on(["GET", "POST"], "/auth/*", (c) => auth.handler(c.req.raw));

  // Meta's deauthorize and data deletion callbacks: signed by Meta, so no session.
  const instagram = integrations?.apps.instagram;
  if (integrations && instagram) {
    app.route(
      "/",
      metaCallbackRoutes(db, { appSecret: instagram.clientSecret, baseUrl: integrations.baseUrl }),
    );
  }

  // Alert email delivery events: signed by Resend, so no session.
  if (emailWebhookSecret) app.route("/", emailWebhookRoutes(db, emailWebhookSecret));

  // Every other /api/* route requires a session; handlers scope queries to c.var.user.id.
  app.use("*", async (c, next) => {
    const result = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!result) return c.json({ error: "unauthorized" }, 401);
    c.set("user", result.user);
    c.set("session", result.session);
    await next();
  });

  app.get("/me", (c) => {
    const { id, name, email } = c.var.user;
    return c.json({ id, name, email });
  });

  app.route(
    "/",
    accountRoutes(db, { auth, ...(integrations?.fetch ? { fetch: integrations.fetch } : {}) }),
  );
  app.route("/", postsRoutes(db));
  app.route("/", accuracyRoutes(db));
  app.route("/", alertRoutes(db, requestAlertCheck));
  app.route("/", forecastRoutes(db));
  app.route("/", postChannelRoutes(db));
  app.route("/", exportRoutes(db));
  // Changing pre-publish settings syncs the user's connection, which re-queues checks.
  const syncUser = async (userId: string) => {
    const [connection] = await db
      .select({ id: schema.account.id })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "buffer")));
    if (connection) await requestSync(connection.id, `settings-${connection.id}-${Date.now()}`);
  };
  app.route("/", preferencesRoutes(db, refreshForecasts, syncUser));
  app.route("/", syncRoutes(db, requestSync, claimManualSync));
  app.route("/", requestRoutes(db, requestForecast, forecastJobState));
  app.route("/", captionRoutes(db, requestForecast, forecastJobState));
  app.route("/", benchmarkRoutes(db));
  app.route("/", compareRoutes(db, requestForecast, forecastJobState));
  app.route("/", countryRoutes(db, requestForecast, forecastJobState, undefined, trends));
  if (integrations) app.route("/", integrationRoutes(db, integrations));
  if (bufferKeySecret)
    app.route("/", bufferKeyRoutes(db, { secret: bufferKeySecret, requestSync }));
  app.route("/", trendsRoutes(db, trends));

  return app;
}
