import { schema } from "@surge/db";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { csvField } from "../exports/csv.ts";
import { pdfSafe } from "../exports/pdf.ts";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_ex_owner", email: "owner@exports-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_ex_other", email: "other@exports-test.surge.dev" };

const server = setupServer();
const { app, db, sql } = createTestApp();
let cookie = "";
let otherCookie = "";

const at = (iso: string) => new Date(iso);
const days = (scale: number) =>
  Array.from({ length: 8 }, (_, day) => ({
    day,
    p10: 50 * scale * (day + 1),
    p50: 100 * scale * (day + 1),
    p90: 200 * scale * (day + 1),
  }));

async function seed(userId: string) {
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: "ch_ex",
      organizationId: "org_ex",
      name: "ada.studio",
      displayName: "Ada Studio",
      service: "instagram",
    })
    .returning();
  if (!channel) throw new Error("channel");
  const base = {
    userId,
    channelId: channel.id,
    organizationId: "org_ex",
    service: "instagram",
    contentHash: "h",
  };
  const rows = await db
    .insert(schema.posts)
    .values(
      [
        {
          ...base,
          bufferPostId: "sent",
          status: "sent",
          text: 'Autumn drop, "knitwear" 🍂\nmade in Leeds',
          dueAt: at("2026-10-10T09:00:00Z"),
          sentAt: at("2026-10-10T09:00:00Z"),
          externalLink: "https://instagram.com/p/1",
        },
        {
          ...base,
          bufferPostId: "formula",
          status: "scheduled",
          text: '=HYPERLINK("http://evil")',
          dueAt: at("2026-10-20T09:00:00Z"),
        },
        {
          ...base,
          bufferPostId: "old",
          status: "draft",
          text: "Outside the range",
          bufferCreatedAt: at("2026-08-01T09:00:00Z"),
        },
      ].map((r) => ({
        bufferCreatedAt: at("2026-10-01T09:00:00Z"),
        ...r,
        bufferUpdatedAt: at("2026-10-01T09:00:00Z"),
      })),
    )
    .returning();
  const ids = Object.fromEntries(rows.map((r) => [r.bufferPostId, r.id]));
  const forecast = {
    userId,
    contentHash: "h",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "channel-baseline",
    targetMetric: "impressions",
    drivers: [],
    explanation: "",
    topics: ["autumn", "knitwear"],
    llmMode: "offline",
  };
  await db.insert(schema.forecasts).values([
    { ...forecast, postId: ids.sent ?? "", days: days(1), createdAt: at("2026-10-09T09:00:00Z") },
    // Made after sending: not the one compared with actuals.
    { ...forecast, postId: ids.sent ?? "", days: days(5), createdAt: at("2026-10-12T09:00:00Z") },
    {
      ...forecast,
      postId: ids.formula ?? "",
      days: days(2),
      sensitive: true,
      sensitiveReason: "Mentions “floods”",
      bestSlots: [{ at: "2026-10-21T10:00:00.000Z", lift: 0.12 }],
      createdAt: at("2026-10-15T09:00:00Z"),
    },
  ]);
  await db.insert(schema.postMetricsDaily).values(
    Array.from({ length: 8 }, (_, day) => ({
      postId: ids.sent ?? "",
      userId,
      day,
      metric: "impressions",
      type: "impressions",
      unit: "count",
      value: 120 * (day + 1),
      capturedAt: at("2026-10-11T09:00:00Z"),
      syncedAt: at("2026-10-11T09:00:00Z"),
    })),
  );
}

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  const record = { tokenRequests: [], graphql: [] };
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  if (!owner) throw new Error("owner");
  await seed(owner.id);
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await sql.end();
});

const RANGE = "from=2026-10-01&to=2026-10-31";
const get = (path: string, c = cookie) => app.request(path, { headers: { cookie: c } });

/** Minimal CSV parser for the test (quotes, doubled quotes, embedded newlines). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += ch;
  }
  return rows;
}

describe("GET /api/exports/forecasts.csv", () => {
  it("exports the range's posts with forecast and result columns", async () => {
    const res = await get(`/api/exports/forecasts.csv?${RANGE}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="forecast-2026-10-01-to-2026-10-31.csv"',
    );
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM for Excel
    // TextDecoder drops the BOM, as Response.text() does.
    const [header, ...rows] = parseCsv(new TextDecoder().decode(bytes));
    expect(rows).toHaveLength(2);
    const records = rows.map((r) => Object.fromEntries((header ?? []).map((h, i) => [h, r[i]])));
    const [sent, scheduled] = records;
    expect(sent).toMatchObject({
      channel: "Ada Studio",
      status: "sent",
      text: 'Autumn drop, "knitwear" 🍂\nmade in Leeds',
      metric: "impressions",
      forecast_median_d7: "800", // the pre-send forecast
      forecast_low_d7: "400",
      forecast_high_d7: "1600",
      actual_day: "7",
      actual: "960",
      result: "within",
      error_vs_median: "0.2",
      best_slot: "",
      topics: "autumn; knitwear",
    });
    expect(scheduled).toMatchObject({
      text: '\'=HYPERLINK("http://evil")',
      sensitive: "true",
      sensitive_reason: "Mentions “floods”",
      best_slot: "2026-10-21T10:00:00.000Z",
      actual: "",
      result: "",
    });
  });

  it("filters by status and range, and is scoped to the user", async () => {
    const sentOnly = parseCsv(
      await (await get(`/api/exports/forecasts.csv?${RANGE}&status=sent`)).text(),
    );
    expect(sentOnly).toHaveLength(2); // header + 1
    const other = parseCsv(
      await (await get(`/api/exports/forecasts.csv?${RANGE}`, otherCookie)).text(),
    );
    expect(other).toHaveLength(1);
    const august = parseCsv(
      await (await get("/api/exports/forecasts.csv?from=2026-08-01&to=2026-08-01")).text(),
    );
    expect(august[1]?.[7]).toBe("Outside the range");
  });

  it("rejects bad ranges and needs a session", async () => {
    expect((await get("/api/exports/forecasts.csv?from=2026-10-31&to=2026-10-01")).status).toBe(
      400,
    );
    expect((await get("/api/exports/forecasts.csv?from=2024-01-01&to=2026-10-01")).status).toBe(
      400,
    );
    expect((await app.request(`/api/exports/forecasts.csv?${RANGE}`)).status).toBe(401);
  });
});

describe("GET /api/exports/forecasts.pdf", () => {
  it("returns a PDF report", async () => {
    const res = await get(`/api/exports/forecasts.pdf?${RANGE}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe("Forecast report");
  });

  it("paginates long reports", async () => {
    const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
    const [channel] = await db
      .select()
      .from(schema.bufferChannels)
      .where(eq(schema.bufferChannels.userId, owner?.id ?? ""));
    await db.insert(schema.posts).values(
      Array.from({ length: 60 }, (_, i) => ({
        userId: owner?.id ?? "",
        channelId: channel?.id ?? "",
        organizationId: "org_ex",
        service: "instagram",
        contentHash: "h",
        bufferPostId: `bulk-${i}`,
        status: "draft",
        text: `Bulk post ${i} with Ünïcödé, “quotes” and 日本語`,
        bufferCreatedAt: at("2026-09-15T09:00:00Z"),
        bufferUpdatedAt: at("2026-09-15T09:00:00Z"),
      })),
    );
    const res = await get("/api/exports/forecasts.pdf?from=2026-09-01&to=2026-09-30");
    const doc = await PDFDocument.load(new Uint8Array(await res.arrayBuffer()));
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(3);
  });
});

describe("export helpers", () => {
  it("quotes and defuses CSV fields", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("+1 555")).toBe("'+1 555");
    expect(csvField(-3)).toBe("-3"); // numbers aren't formulas
    expect(csvField(null)).toBe("");
  });

  it("keeps what the standard PDF fonts can draw", () => {
    expect(pdfSafe("Café — “ok” 🍂 日本\n#tag")).toBe("Café — “ok” #tag");
  });
});
