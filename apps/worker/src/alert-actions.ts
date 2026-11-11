import { type Db, schema } from "@surge/db";
import { ALERT_EMAILS_PER_DAY, type AlertActionPayload, DEFAULT_QUIET_HOURS } from "@surge/shared";
import { countryName } from "@surge/shared/countries";
import { and, count, desc, eq, gte, sql } from "drizzle-orm";

const BUFFER_APP = "https://publish.buffer.com/";
/** Messages about a post due this soon go out even in quiet hours. */
const URGENT_MS = 2 * 3_600_000;

export type SendEmail = (msg: {
  to: string;
  subject: string;
  text: string;
  html: string;
}) => Promise<{ id: string }>;
export type RequestCaptions = (postId: string, jobId: string) => Promise<void>;

export type AlertActionDeps = {
  db: Db;
  /** Null when no email provider is set up (EMAIL_API_KEY). */
  sendEmail: SendEmail | null;
  requestCaptions: RequestCaptions;
  /** The app's public origin, for links. */
  appUrl: string;
  now?: () => Date;
};

export type AlertActionResult =
  | { status: "done"; detail: string }
  | { status: "skipped"; reason: string }
  | { status: "deferred"; until: Date };

type Message = { title: string; body: string; link: string };

function localHour(at: Date, timezone: string | null): number {
  try {
    return Number(
      new Intl.DateTimeFormat("en-GB", {
        hour: "numeric",
        hourCycle: "h23",
        timeZone: timezone ?? "UTC",
      }).format(at),
    );
  } catch {
    return at.getUTCHours();
  }
}

/** Whether `at` falls in quiet hours (start > end spans midnight), and when they end. */
export function quietUntil(
  at: Date,
  timezone: string | null,
  { start, end }: { start: number; end: number },
): Date | null {
  const h = localHour(at, timezone);
  const quiet = start === end ? false : start > end ? h >= start || h < end : h >= start && h < end;
  if (!quiet) return null;
  // Step forward to the first hour that isn't quiet.
  for (let i = 1; i <= 24; i++) {
    const t = new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000 + i * 3_600_000);
    if (localHour(t, timezone) === end) return t;
  }
  return null;
}

function formatTime(iso: Date, timezone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone: timezone ?? "UTC",
    }).format(iso);
  } catch {
    return iso.toUTCString();
  }
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

function emailHtml(m: Message): string {
  return `<!doctype html><html><body style="margin:0;background:#f6faf8;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<p style="font-weight:700;font-size:20px;margin:0 0 16px">${esc(m.title)}</p>
${m.body
  .split("\n")
  .map(
    (l) => `<p style="font-size:15px;line-height:1.5;margin:0 0 10px;color:#334155">${esc(l)}</p>`,
  )
  .join("")}
<p style="margin:20px 0">
<a href="${esc(BUFFER_APP)}" style="display:inline-block;background:#7c4ddf;color:#fff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:999px">Open in Buffer</a>
<a href="${esc(m.link)}" style="display:inline-block;margin-left:8px;color:#7c4ddf;font-weight:700;text-decoration:none;padding:10px 4px">View alert</a>
</p>
<p style="font-size:12px;color:#64748b;margin-top:28px">You get this because you set an alert in Forecast. Turn alert emails off or set quiet hours in Settings, or pause the alert from its page. Forecast can't change your posts; you make the change in Buffer.</p>
</div></body></html>`;
}

/** Carry out one action of a fired trigger. Idempotent per trigger, check and action. */
export async function runAlertAction(
  deps: AlertActionDeps,
  p: AlertActionPayload,
): Promise<AlertActionResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const [row] = await db
    .select({
      alert: schema.alerts,
      post: {
        id: schema.posts.id,
        dueAt: schema.posts.dueAt,
        text: schema.posts.text,
      },
      channel: schema.bufferChannels.displayName,
      channelName: schema.bufferChannels.name,
      timezone: schema.bufferChannels.timezone,
      email: schema.user.email,
    })
    .from(schema.alerts)
    .innerJoin(schema.posts, eq(schema.posts.id, schema.alerts.postId))
    .innerJoin(schema.bufferChannels, eq(schema.bufferChannels.id, schema.posts.channelId))
    .innerJoin(schema.user, eq(schema.user.id, schema.alerts.userId))
    .where(eq(schema.alerts.id, p.alertId));
  if (!row) return { status: "skipped", reason: "missing" };
  const { alert, post } = row;
  const [trigger] = await db
    .select()
    .from(schema.alertTriggers)
    .where(eq(schema.alertTriggers.id, p.triggerId));
  const [prefs] = await db
    .select()
    .from(schema.userPreferences)
    .where(eq(schema.userPreferences.userId, alert.userId));
  const tz = row.timezone;
  const recipient = row.email;
  const channel = row.channel || row.channelName;
  const link = `${deps.appUrl.replace(/\/$/, "")}/posts/${post.id}?tab=alerts`;
  const dedup = (what: string) => `${p.triggerId}:${p.checkedAt}:${what}`;

  // A better time from the post's latest forecast (its best slots), if one is still ahead.
  const [forecast] = await db
    .select({ bestSlots: schema.forecasts.bestSlots })
    .from(schema.forecasts)
    .where(and(eq(schema.forecasts.postId, post.id), eq(schema.forecasts.requestedBy, "system")))
    .orderBy(desc(schema.forecasts.createdAt))
    .limit(1);
  const slot = (forecast?.bestSlots ?? [])
    .map((s) => ({ at: new Date(s.at), lift: s.lift }))
    .filter((s) => s.at > now && (!post.dueAt || s.at.getTime() !== post.dueAt.getTime()))
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const slotLine = slot
    ? `A good time inside the trend: ${formatTime(slot.at, tz)}${slot.lift > 0 ? ` (about ${Math.round(slot.lift * 100)}% more than its current time)` : ""}.`
    : null;

  const where = p.country ? ` in ${countryName(p.country)}` : "";
  const due = post.dueAt ? formatTime(post.dueAt, tz) : "soon";
  const falling = trigger?.direction === "falling";
  const hold = p.action === "hold_warning";
  const message: Message = hold
    ? {
        title: "Consider holding this post",
        body: [
          `${p.sensitiveReason ?? "A sensitive story is trending"}${where}, close to “${p.keyword ?? "your keywords"}”.`,
          `Your post on ${channel} is due ${due}. Consider holding or changing it in Buffer.`,
        ].join("\n"),
        link,
      }
    : falling
      ? {
          title: `“${p.keyword ?? "Your topic"}” has cooled off${where}`,
          body: [
            `The alert score fell to ${p.score}.`,
            `Your post on ${channel} is due ${due}. Consider moving it to when the topic picks up again.`,
          ].join("\n"),
          link,
        }
      : {
          title: `“${p.keyword ?? "Your topic"}” is trending${where}`,
          body: [
            `Alert score ${p.score} of 99${p.trend && p.trend !== p.keyword ? `, closest trend “${p.trend}”` : ""}.`,
            `Your post on ${channel} is due ${due}. Consider posting it now.`,
            ...(slotLine ? [slotLine] : []),
          ].join("\n"),
          link,
        };

  const event = (kind: string, data: Record<string, unknown>) =>
    db.insert(schema.alertEvents).values({
      alertId: alert.id,
      userId: alert.userId,
      kind,
      data: { action: p.action, ...data },
      triggerId: p.triggerId,
      at: now,
    });

  async function inApp(m: Message, key: string): Promise<boolean> {
    const inserted = await db
      .insert(schema.notifications)
      .values({
        userId: alert.userId,
        alertId: alert.id,
        channel: "in_app",
        title: m.title,
        body: m.body,
        link: `/posts/${post.id}?tab=alerts`,
        deliveryStatus: "delivered",
        dedupKey: dedup(key),
      })
      .onConflictDoNothing()
      .returning({ id: schema.notifications.id });
    return inserted.length > 0;
  }

  async function email(m: Message, key: string): Promise<AlertActionResult> {
    const record = (status: string, providerId: string | null = null) =>
      db
        .insert(schema.notifications)
        .values({
          userId: alert.userId,
          alertId: alert.id,
          channel: "email",
          title: m.title,
          body: m.body,
          link: m.link,
          deliveryStatus: status,
          providerId,
          dedupKey: dedup(key),
        })
        .onConflictDoNothing()
        .returning({ id: schema.notifications.id });
    const [already] = await db
      .select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(eq(schema.notifications.dedupKey, dedup(key)));
    if (already) return { status: "skipped", reason: "already sent" };
    if (prefs && !prefs.alertEmails) {
      await record("skipped");
      await event("notified", { status: "email is off in Settings" });
      return { status: "skipped", reason: "off" };
    }
    const urgent = post.dueAt ? post.dueAt.getTime() - now.getTime() <= URGENT_MS : false;
    const until = urgent
      ? null
      : quietUntil(now, tz, {
          start: prefs?.quietStart ?? DEFAULT_QUIET_HOURS.start,
          end: prefs?.quietEnd ?? DEFAULT_QUIET_HOURS.end,
        });
    if (until) return { status: "deferred", until };
    const [{ sent } = { sent: 0 }] = await db
      .select({ sent: count() })
      .from(schema.notifications)
      .where(
        and(
          eq(schema.notifications.userId, alert.userId),
          eq(schema.notifications.channel, "email"),
          sql`${schema.notifications.deliveryStatus} in ('sent', 'delivered')`,
          gte(schema.notifications.createdAt, new Date(now.getTime() - 86_400_000)),
        ),
      );
    if (sent >= ALERT_EMAILS_PER_DAY) {
      await record("skipped");
      await event("notified", { status: `skipped: ${ALERT_EMAILS_PER_DAY} alert emails today` });
      return { status: "skipped", reason: "daily limit" };
    }
    if (!deps.sendEmail) {
      await record("skipped");
      await event("notified", { status: "email isn't set up yet" });
      return { status: "skipped", reason: "no provider" };
    }
    try {
      const { id } = await deps.sendEmail({
        to: recipient,
        subject: m.title,
        text: `${m.body}\n\nOpen in Buffer: ${BUFFER_APP}\nView alert: ${m.link}`,
        html: emailHtml(m),
      });
      await record("sent", id);
      await event("notified", { status: "email sent" });
      return { status: "done", detail: "email sent" };
    } catch (err) {
      await record("failed");
      await event("failed", {
        reason: `email: ${err instanceof Error ? err.message : String(err)}`,
      });
      throw err;
    }
  }

  switch (p.action) {
    case "in_app": {
      const fresh = await inApp(message, "in_app");
      if (fresh) await event("notified", { status: "shown in Forecast" });
      return { status: "done", detail: "in-app" };
    }
    case "email":
      return email(message, "email");
    case "suggest_time": {
      if (!slot) {
        await event("notified", { status: "no better time ahead in the forecast" });
        return { status: "skipped", reason: "no slot" };
      }
      // Its own note unless the in-app message (which includes it) also goes out.
      if (!trigger?.actions.includes("in_app")) {
        await inApp(
          { title: `A better time for your ${channel} post`, body: slotLine ?? "", link },
          "suggest_time",
        );
      }
      await event("notified", { status: `suggested ${formatTime(slot.at, tz)}` });
      return { status: "done", detail: "slot" };
    }
    case "tie_in_caption": {
      await deps.requestCaptions(
        post.id,
        `captions-${post.id}-alert-${p.checkedAt.replace(/[^0-9]/g, "")}`,
      );
      await event("notified", { status: "caption ideas requested" });
      return { status: "done", detail: "captions" };
    }
    case "hold_warning": {
      await inApp(message, "hold_warning");
      await event("notified", { status: "hold warning shown" });
      if (trigger?.actions.includes("email")) return email(message, "hold_warning_email");
      return { status: "done", detail: "hold" };
    }
  }
}
