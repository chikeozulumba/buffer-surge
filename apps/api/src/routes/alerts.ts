import { type Db, schema } from "@surge/db";
import {
  ALERT_ACTION_NAMES,
  ALERT_MAX_ACTIVE_PER_USER,
  type AlertEvent,
  type AlertInput,
  type AlertSuggestion,
  type AlertSummary,
  type AlertView,
  alertActionType,
  alertCheck,
  alertInput,
  alertSource,
  alertStatus,
  keywordOrigin,
  POST_STATUS_GROUPS,
  postHashtags,
  postPhrases,
} from "@surge/shared";
import { normalizeTerm } from "@surge/sources";
import { and, asc, count, desc, eq, gt, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";

/** Queue a check for an alert now (the worker's scheduler runs the rest). */
export type RequestAlertCheck = (alertId: string) => Promise<void>;

const UNSENT = new Set<string>([...POST_STATUS_GROUPS.draft, ...POST_STATUS_GROUPS.scheduled]);
const DAY_MS = 86_400_000;
const EVENTS_PAGE = 30;

const { alerts, alertKeywords, alertTriggers, alertChecks, alertEvents, notifications, posts } =
  schema;

/** A plain sentence for each event in the activity feed. */
export function eventSummary(kind: string, data: Record<string, unknown>): string {
  const n = (k: string) => (typeof data[k] === "number" ? (data[k] as number) : null);
  const s = (k: string) => (typeof data[k] === "string" ? (data[k] as string) : null);
  switch (kind) {
    case "created":
      return "Alert created";
    case "edited":
      return "Alert edited";
    case "paused":
      return "Paused";
    case "resumed":
      return "Resumed";
    case "checked": {
      const from = n("from");
      const to = n("score");
      const by = s("keyword");
      return from === null
        ? `First check: score ${to}`
        : `Score moved from ${from} to ${to}${by ? `, mostly on “${by}”` : ""}`;
    }
    case "fired": {
      const t = n("threshold");
      return `Trigger fired: score ${n("score")} ${s("direction") === "falling" ? "fell below" : "reached"} ${t}`;
    }
    case "notified": {
      const action = alertActionType.safeParse(s("action"));
      const status = s("status");
      return `${action.success ? ALERT_ACTION_NAMES[action.data] : "Action"}: ${status ?? "done"}`;
    }
    case "failed":
      return `Couldn't complete an action: ${s("reason") ?? "unknown error"}`;
    case "ended":
      return `Ended: ${
        {
          sent: "the post went out",
          deleted: "the post was deleted",
          rescheduled: "the post moved past the alert's end",
          expired: "the end time passed",
          user: "deleted",
        }[s("reason") ?? ""] ?? "stopped"
      }`;
    default:
      return kind;
  }
}

async function liveTrendTerms(db: Db, countries: readonly string[]): Promise<string[]> {
  if (!countries.length) return [];
  const rows = await db
    .select({ term: schema.trends.normalizedTerm })
    .from(schema.trends)
    .where(
      and(inArray(schema.trends.country, [...countries]), gt(schema.trends.expiresAt, new Date())),
    );
  return rows.map((r) => r.term);
}

/** A keyword matches a trend when every word of the shorter is in the longer. */
export function lexicalMatch(keyword: string, terms: readonly string[]): boolean {
  const kw = normalizeTerm(keyword).split(" ");
  return terms.some((t) => {
    const tw = t.split(" ");
    const [short, long] = kw.length <= tw.length ? [kw, tw] : [tw, kw];
    return short.every((w) => long.includes(w));
  });
}

export function alertRoutes(
  db: Db,
  requestAlertCheck: RequestAlertCheck = async () => {},
  now = () => new Date(),
) {
  const app = new Hono<AppEnv>();

  const ownPost = async (id: string, userId: string) => {
    const [p] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, id), eq(posts.userId, userId)));
    return p ?? null;
  };
  const ownAlert = async (id: string, userId: string) => {
    const parsed = z.uuid().safeParse(id);
    if (!parsed.success) return null;
    const [a] = await db
      .select()
      .from(alerts)
      .where(and(eq(alerts.id, parsed.data), eq(alerts.userId, userId)));
    return a ?? null;
  };

  async function view(alert: typeof alerts.$inferSelect): Promise<AlertView> {
    const [keywords, triggers, [latest]] = await Promise.all([
      db
        .select()
        .from(alertKeywords)
        .where(eq(alertKeywords.alertId, alert.id))
        .orderBy(asc(alertKeywords.rank)),
      db.select().from(alertTriggers).where(eq(alertTriggers.alertId, alert.id)),
      db
        .select()
        .from(alertChecks)
        .where(eq(alertChecks.alertId, alert.id))
        .orderBy(desc(alertChecks.checkedAt))
        .limit(1),
    ]);
    const next =
      alert.status === "active"
        ? new Date((alert.lastCheckedAt ?? now()).getTime() + alert.intervalMinutes * 60_000)
        : null;
    const parsedLatest = latest
      ? alertCheck.safeParse({
          checkedAt: latest.checkedAt.toISOString(),
          score: latest.score,
          keywords: latest.breakdown.keywords.map(({ raw: _raw, ...k }) => k),
          sourcesUsed: latest.sourcesUsed,
          sensitive: latest.sensitive,
          sensitiveReason: latest.breakdown.sensitiveReason,
        })
      : null;
    return {
      id: alert.id,
      postId: alert.postId,
      status: alertStatus.catch("active").parse(alert.status),
      endedReason: alert.endedReason,
      keywords: keywords.map((k) => ({
        keyword: k.keyword,
        rank: k.rank,
        origin: keywordOrigin.catch("user").parse(k.origin),
      })),
      intervalMinutes: alert.intervalMinutes,
      countries: alert.countries,
      sources: alert.sources.flatMap((s) => {
        const p = alertSource.safeParse(s);
        return p.success ? [p.data] : [];
      }),
      endsAt: alert.endsAt?.toISOString() ?? null,
      triggers: triggers.map((t) => ({
        id: t.id,
        direction: t.direction === "falling" ? "falling" : "rising",
        threshold: t.threshold,
        consecutive: t.consecutive,
        repeatAfterMinutes: t.repeatAfterMinutes,
        actions: t.actions.flatMap((a) => {
          const p = alertActionType.safeParse(a);
          return p.success ? [p.data] : [];
        }),
        lastFiredAt: t.lastFiredAt?.toISOString() ?? null,
      })),
      lastCheckedAt: alert.lastCheckedAt?.toISOString() ?? null,
      nextCheckAt: next?.toISOString() ?? null,
      lastScore: alert.lastScore,
      latest: parsedLatest?.success ? parsedLatest.data : null,
      createdAt: alert.createdAt.toISOString(),
    };
  }

  async function writeKeywordsAndTriggers(
    tx: Pick<Db, "insert" | "delete">,
    alertId: string,
    input: AlertInput,
  ) {
    await tx.delete(alertKeywords).where(eq(alertKeywords.alertId, alertId));
    await tx.insert(alertKeywords).values(
      input.keywords.map((k, i) => ({
        alertId,
        rank: i + 1,
        keyword: k.keyword.trim(),
        normalized: normalizeTerm(k.keyword),
        origin: k.origin,
      })),
    );
    await tx.delete(alertTriggers).where(eq(alertTriggers.alertId, alertId));
    await tx.insert(alertTriggers).values(
      input.triggers.map((t) => ({
        alertId,
        direction: t.direction,
        threshold: t.threshold,
        consecutive: t.consecutive,
        repeatAfterMinutes: t.repeatAfterMinutes,
        actions: t.actions,
      })),
    );
  }

  const event = (
    alertId: string,
    userId: string,
    kind: string,
    data: Record<string, unknown> = {},
  ) => db.insert(alertEvents).values({ alertId, userId, kind, data, at: now() });

  // ── Suggestions ──────────────────────────────────────────────────────
  app.get("/posts/:id/alert-suggestions", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const post = await ownPost(id.data, c.var.user.id);
    if (!post) return c.json({ error: "not found" }, 404);
    const [forecast] = await db
      .select({ topics: schema.forecasts.topics })
      .from(schema.forecasts)
      .where(and(eq(schema.forecasts.postId, post.id), eq(schema.forecasts.requestedBy, "system")))
      .orderBy(desc(schema.forecasts.createdAt))
      .limit(1);
    const [prefs] = await db
      .select({ countries: schema.userPreferences.targetCountries })
      .from(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, c.var.user.id));
    const terms = await liveTrendTerms(db, prefs?.countries ?? []);
    const seen = new Set<string>();
    const out: AlertSuggestion[] = [];
    const add = (keyword: string, origin: AlertSuggestion["origin"]) => {
      const k = keyword.trim();
      const key = normalizeTerm(k);
      if (k.length < 2 || k.length > 60 || seen.has(key)) return;
      seen.add(key);
      out.push({ keyword: k, origin, trending: lexicalMatch(k, terms) });
    };
    for (const h of postHashtags(post.text)) add(h, "hashtag");
    for (const t of forecast?.topics ?? []) add(t, "topic");
    for (const p of postPhrases(post.text)) add(p, "phrase");
    return c.json({ suggestions: out.slice(0, 18) });
  });

  // ── One post's alert ─────────────────────────────────────────────────
  app.get("/posts/:id/alert", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const post = await ownPost(id.data, c.var.user.id);
    if (!post) return c.json({ error: "not found" }, 404);
    // The live alert, else the most recent ended one (for its history).
    const [alert] = await db
      .select()
      .from(alerts)
      .where(eq(alerts.postId, post.id))
      .orderBy(sql`${alerts.status} = 'ended'`, desc(alerts.createdAt))
      .limit(1);
    return c.json({ alert: alert ? await view(alert) : null });
  });

  app.post("/posts/:id/alert", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const body = alertInput.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid alert", issues: body.error.issues }, 400);
    const post = await ownPost(id.data, c.var.user.id);
    if (!post || post.deletedAt) return c.json({ error: "not found" }, 404);
    if (!UNSENT.has(post.status) || !post.dueAt || post.dueAt <= now()) {
      return c.json({ error: "Alerts are for posts with a time that hasn't passed yet." }, 409);
    }
    const [{ n } = { n: 0 }] = await db
      .select({ n: count() })
      .from(alerts)
      .where(and(eq(alerts.userId, c.var.user.id), ne(alerts.status, "ended")));
    if (n >= ALERT_MAX_ACTIVE_PER_USER) {
      return c.json(
        { error: `You can have up to ${ALERT_MAX_ACTIVE_PER_USER} alerts at a time.` },
        429,
      );
    }
    const [live] = await db
      .select({ id: alerts.id })
      .from(alerts)
      .where(and(eq(alerts.postId, post.id), ne(alerts.status, "ended")));
    if (live) return c.json({ error: "This post already has an alert." }, 409);

    const input = body.data;
    const alert = await db.transaction(async (tx) => {
      const [a] = await tx
        .insert(alerts)
        .values({
          userId: c.var.user.id,
          postId: post.id,
          intervalMinutes: input.intervalMinutes,
          countries: input.countries,
          sources: input.sources,
          endsAt: input.endsAt ? new Date(input.endsAt) : null,
        })
        .returning();
      if (!a) throw new Error("alert insert returned nothing");
      await writeKeywordsAndTriggers(tx, a.id, input);
      return a;
    });
    await event(alert.id, c.var.user.id, "created", {
      keywords: input.keywords.map((k) => k.keyword),
    });
    await requestAlertCheck(alert.id);
    return c.json({ alert: await view(alert) }, 201);
  });

  // ── Account list ─────────────────────────────────────────────────────
  app.get("/alerts", async (c) => {
    const rows = await db
      .select({
        alert: alerts,
        text: posts.text,
        service: posts.service,
        dueAt: posts.dueAt,
        channel: schema.bufferChannels.displayName,
        channelName: schema.bufferChannels.name,
      })
      .from(alerts)
      .innerJoin(posts, eq(posts.id, alerts.postId))
      .innerJoin(schema.bufferChannels, eq(schema.bufferChannels.id, posts.channelId))
      .where(
        and(
          eq(alerts.userId, c.var.user.id),
          // Ended ones stay listed for a week.
          sql`(${alerts.status} <> 'ended' or ${alerts.updatedAt} > ${new Date(now().getTime() - 7 * DAY_MS).toISOString()}::timestamptz)`,
        ),
      )
      .orderBy(desc(alerts.createdAt));
    const summaries = await alertSummaries(
      db,
      rows.map((r) => r.alert.postId),
      now,
    );
    return c.json({
      alerts: rows.map((r) => ({
        id: r.alert.id,
        postId: r.alert.postId,
        preview: r.text.trim().slice(0, 140),
        channel: r.channel || r.channelName,
        service: r.service,
        dueAt: r.dueAt?.toISOString() ?? null,
        summary: summaries.get(r.alert.postId) ?? {
          status: alertStatus.catch("active").parse(r.alert.status),
          score: r.alert.lastScore,
          firedAt: null,
          topKeyword: null,
          lastCheckedAt: r.alert.lastCheckedAt?.toISOString() ?? null,
        },
      })),
    });
  });

  // ── Edit, pause, resume, delete ──────────────────────────────────────
  app.put("/alerts/:id", async (c) => {
    const alert = await ownAlert(c.req.param("id"), c.var.user.id);
    if (!alert) return c.json({ error: "not found" }, 404);
    if (alert.status === "ended") return c.json({ error: "This alert has ended." }, 409);
    const body = alertInput.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid alert", issues: body.error.issues }, 400);
    const input = body.data;
    await db.transaction(async (tx) => {
      await tx
        .update(alerts)
        .set({
          intervalMinutes: input.intervalMinutes,
          countries: input.countries,
          sources: input.sources,
          endsAt: input.endsAt ? new Date(input.endsAt) : null,
        })
        .where(eq(alerts.id, alert.id));
      await writeKeywordsAndTriggers(tx, alert.id, input);
    });
    await event(alert.id, c.var.user.id, "edited", {
      keywords: input.keywords.map((k) => k.keyword),
    });
    if (alert.status === "active") await requestAlertCheck(alert.id);
    const [fresh] = await db.select().from(alerts).where(eq(alerts.id, alert.id));
    return c.json({ alert: fresh ? await view(fresh) : null });
  });

  for (const [path, from, to, kind] of [
    ["pause", "active", "paused", "paused"],
    ["resume", "paused", "active", "resumed"],
  ] as const) {
    app.post(`/alerts/:id/${path}`, async (c) => {
      const alert = await ownAlert(c.req.param("id"), c.var.user.id);
      if (!alert) return c.json({ error: "not found" }, 404);
      if (alert.status !== from) return c.json({ error: `The alert isn't ${from}.` }, 409);
      const [updated] = await db
        .update(alerts)
        .set({ status: to })
        .where(eq(alerts.id, alert.id))
        .returning();
      await event(alert.id, c.var.user.id, kind);
      if (to === "active") await requestAlertCheck(alert.id);
      return c.json({ alert: updated ? await view(updated) : null });
    });
  }

  app.delete("/alerts/:id", async (c) => {
    const alert = await ownAlert(c.req.param("id"), c.var.user.id);
    if (!alert) return c.json({ error: "not found" }, 404);
    await db.delete(alerts).where(eq(alerts.id, alert.id));
    return c.body(null, 204);
  });

  // ── History ──────────────────────────────────────────────────────────
  app.get("/alerts/:id/checks", async (c) => {
    const alert = await ownAlert(c.req.param("id"), c.var.user.id);
    if (!alert) return c.json({ error: "not found" }, 404);
    const q = z
      .object({ from: z.iso.datetime({ offset: true }).optional() })
      .safeParse(c.req.query());
    const from =
      q.success && q.data.from ? new Date(q.data.from) : new Date(now().getTime() - 14 * DAY_MS);
    const rows = await db
      .select({ checkedAt: alertChecks.checkedAt, score: alertChecks.score })
      .from(alertChecks)
      .where(and(eq(alertChecks.alertId, alert.id), gte(alertChecks.checkedAt, from)))
      .orderBy(asc(alertChecks.checkedAt))
      .limit(2000);
    return c.json({
      checks: rows.map((r) => ({ checkedAt: r.checkedAt.toISOString(), score: r.score })),
    });
  });

  const eventKinds: Record<string, string[]> = {
    triggers: ["fired"],
    notifications: ["notified", "failed"],
    changes: ["created", "edited", "paused", "resumed", "ended"],
  };
  app.get("/alerts/:id/events", async (c) => {
    const alert = await ownAlert(c.req.param("id"), c.var.user.id);
    if (!alert) return c.json({ error: "not found" }, 404);
    const q = z
      .object({
        kind: z.enum(["all", "triggers", "notifications", "changes"]).default("all"),
        cursor: z.iso.datetime({ offset: true }).optional(),
      })
      .safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query" }, 400);
    const where = [eq(alertEvents.alertId, alert.id)];
    if (q.data.kind !== "all") where.push(inArray(alertEvents.kind, eventKinds[q.data.kind] ?? []));
    if (q.data.cursor) where.push(lt(alertEvents.at, new Date(q.data.cursor)));
    const rows = await db
      .select()
      .from(alertEvents)
      .where(and(...where))
      .orderBy(desc(alertEvents.at))
      .limit(EVENTS_PAGE + 1);
    const page = rows.slice(0, EVENTS_PAGE);
    const events: AlertEvent[] = page.map((e) => ({
      id: e.id,
      at: e.at.toISOString(),
      kind: e.kind as AlertEvent["kind"],
      summary: eventSummary(e.kind, e.data),
      data: e.data,
    }));
    return c.json({
      events,
      nextCursor: rows.length > EVENTS_PAGE ? (page.at(-1)?.at.toISOString() ?? null) : null,
    });
  });

  // ── Notifications (the bell) ─────────────────────────────────────────
  app.get("/notifications", async (c) => {
    const where = and(eq(notifications.userId, c.var.user.id), eq(notifications.channel, "in_app"));
    const [rows, [{ unread } = { unread: 0 }]] = await Promise.all([
      db.select().from(notifications).where(where).orderBy(desc(notifications.createdAt)).limit(30),
      db
        .select({ unread: count() })
        .from(notifications)
        .where(and(where, sql`${notifications.readAt} is null`)),
    ]);
    return c.json({
      notifications: rows.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        link: n.link,
        readAt: n.readAt?.toISOString() ?? null,
        createdAt: n.createdAt.toISOString(),
      })),
      unread,
    });
  });

  app.post("/notifications/read", async (c) => {
    const body = z
      .object({ ids: z.array(z.uuid()).max(100).optional() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "invalid request" }, 400);
    const where = [eq(notifications.userId, c.var.user.id), sql`${notifications.readAt} is null`];
    if (body.data.ids) where.push(inArray(notifications.id, body.data.ids));
    await db
      .update(notifications)
      .set({ readAt: now() })
      .where(and(...where));
    return c.body(null, 204);
  });

  return app;
}

/** Each post's latest alert as the Posts list shows it. */
export async function alertSummaries(
  db: Db,
  postIds: readonly string[],
  now = () => new Date(),
): Promise<Map<string, AlertSummary>> {
  const out = new Map<string, AlertSummary>();
  if (!postIds.length) return out;
  const rows = await db
    .select()
    .from(alerts)
    .where(inArray(alerts.postId, [...postIds]))
    .orderBy(sql`${alerts.status} = 'ended'`, desc(alerts.createdAt));
  const latest = new Map<string, typeof alerts.$inferSelect>();
  for (const a of rows) if (!latest.has(a.postId)) latest.set(a.postId, a);
  const ids = [...latest.values()].map((a) => a.id);
  if (!ids.length) return out;
  const since = new Date(now().getTime() - DAY_MS);
  const [fired, tops] = await Promise.all([
    db
      .select({ alertId: alertTriggers.alertId, at: sql<Date>`max(${alertTriggers.lastFiredAt})` })
      .from(alertTriggers)
      .where(and(inArray(alertTriggers.alertId, ids), gte(alertTriggers.lastFiredAt, since)))
      .groupBy(alertTriggers.alertId),
    db
      .select({ alertId: alertKeywords.alertId, keyword: alertKeywords.keyword })
      .from(alertKeywords)
      .where(and(inArray(alertKeywords.alertId, ids), eq(alertKeywords.rank, 1))),
  ]);
  const firedBy = new Map(fired.map((f) => [f.alertId, f.at]));
  const topBy = new Map(tops.map((t) => [t.alertId, t.keyword]));
  for (const [postId, a] of latest) {
    // Ended alerts show on cards for a week after.
    if (a.status === "ended" && a.updatedAt.getTime() < now().getTime() - 7 * DAY_MS) continue;
    const firedAt = firedBy.get(a.id);
    out.set(postId, {
      status: alertStatus.catch("active").parse(a.status),
      score: a.lastScore,
      firedAt: firedAt ? new Date(firedAt).toISOString() : null,
      topKeyword: topBy.get(a.id) ?? null,
      lastCheckedAt: a.lastCheckedAt?.toISOString() ?? null,
    });
  }
  return out;
}
