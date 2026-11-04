import type { Db } from "@surge/db";
import { exportsQuery, isoDay } from "@surge/shared";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";
import { toCsv } from "../exports/csv.ts";
import { toPdf } from "../exports/pdf.ts";
import { exportRows } from "../exports/rows.ts";

/** CSV and PDF exports of the signed-in user's forecasts and results. */
export function exportRoutes(db: Db, now: () => Date = () => new Date()) {
  const app = new Hono<AppEnv>();

  const load = async (raw: Record<string, string>, userId: string) => {
    const q = exportsQuery.safeParse(raw);
    if (!q.success) return null;
    const { rows, truncated } = await exportRows(db, { userId, ...q.data });
    const to = new Date(q.data.until.getTime() - 86_400_000);
    return { ...q.data, rows, truncated, name: `forecast-${isoDay(q.data.from)}-to-${isoDay(to)}` };
  };

  const headers = (type: string, filename: string, truncated: boolean) => ({
    "content-type": type,
    "content-disposition": `attachment; filename="${filename}"`,
    "cache-control": "private, no-store",
    "x-surge-truncated": String(truncated),
  });

  app.get("/exports/forecasts.csv", async (c) => {
    const data = await load(c.req.query(), c.var.user.id);
    if (!data) return c.json({ error: "invalid query" }, 400);
    return c.body(
      toCsv(data.rows),
      200,
      headers("text/csv; charset=utf-8", `${data.name}.csv`, data.truncated),
    );
  });

  app.get("/exports/forecasts.pdf", async (c) => {
    const data = await load(c.req.query(), c.var.user.id);
    if (!data) return c.json({ error: "invalid query" }, 400);
    const pdf = await toPdf(data.rows, {
      from: data.from,
      until: data.until,
      owner: c.var.user.name || c.var.user.email,
      generatedAt: now(),
      truncated: data.truncated,
    });
    return c.body(
      pdf.slice().buffer,
      200,
      headers("application/pdf", `${data.name}.pdf`, data.truncated),
    );
  });

  return app;
}
