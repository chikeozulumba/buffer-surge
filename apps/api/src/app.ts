import { Hono } from "hono";
import { logger } from "hono/logger";

export function createApp() {
  const app = new Hono().basePath("/api");
  app.use(logger());
  app.get("/health", (c) => c.json({ ok: true }));
  return app;
}
