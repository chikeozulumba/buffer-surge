import type { Db } from "@surge/db";
import { Hono } from "hono";
import { logger } from "hono/logger";
import type { Auth } from "./auth.ts";
import { exportRoutes } from "./routes/exports.ts";
import { forecastRoutes } from "./routes/forecasts.ts";
import { postsRoutes } from "./routes/posts.ts";
import { preferencesRoutes, type RefreshForecasts } from "./routes/preferences.ts";
import { type RequestSync, syncRoutes } from "./routes/sync.ts";
import { type TrendsDeps, trendsRoutes } from "./routes/trends.ts";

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
  log = true,
}: {
  auth: Auth;
  db: Db;
  trends: TrendsDeps;
  refreshForecasts?: RefreshForecasts;
  requestSync?: RequestSync;
  log?: boolean;
}) {
  const app = new Hono<AppEnv>().basePath("/api");
  // Paths only: query strings can carry OAuth codes and state (the Buffer callback).
  if (log) app.use(logger((line, ...rest) => console.log(line.replace(/\?\S*/, ""), ...rest)));

  app.get("/health", (c) => c.json({ ok: true }));

  app.on(["GET", "POST"], "/auth/*", (c) => auth.handler(c.req.raw));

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

  app.route("/", postsRoutes(db));
  app.route("/", forecastRoutes(db));
  app.route("/", exportRoutes(db));
  app.route("/", preferencesRoutes(db, refreshForecasts));
  app.route("/", syncRoutes(db, requestSync));
  app.route("/", trendsRoutes(db, trends));

  return app;
}
