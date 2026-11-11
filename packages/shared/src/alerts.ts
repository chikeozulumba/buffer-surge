import { z } from "zod";
import { countryCode } from "./countries.ts";

/**
 * Alerts: watch the trends around a scheduled post and act when its topic
 * peaks. Spec: docs/specs/alerts.md. Every tunable lives here.
 */

// ── Limits and defaults ────────────────────────────────────────────────

export const ALERT_MAX_KEYWORDS = 9;
export const ALERT_MAX_TRIGGERS = 3;
export const ALERT_MAX_ACTIVE_PER_USER = 10;
export const ALERT_INTERVALS = [15, 30, 60, 120, 240] as const;
export const ALERT_DEFAULT_INTERVAL = 30;
export const ALERT_DEFAULT_THRESHOLD = 70;
export const ALERT_DEFAULT_CONSECUTIVE = 2;
/** Keyword-interest lookups (DataForSEO) per user per day; past it, search momentum drops out. */
export const ALERT_KEYWORD_LOOKUPS_PER_DAY = 300;
/** Alert emails per user per day. */
export const ALERT_EMAILS_PER_DAY = 20;
/** Default quiet hours (local), when only "due within 2 hours" messages send. */
export const DEFAULT_QUIET_HOURS = { start: 22, end: 7 } as const;

// ── Scoring (mirrored in services/ml/surge_ml/alerts.py) ───────────────

/** Weights of the three signals in a keyword's score; missing ones drop out. */
export const ALERT_SIGNAL_WEIGHTS = { trend: 0.5, search: 0.3, news: 0.2 } as const;
/** Rank r (1 = top) weighs RANK_DECAY^(r−1). */
export const ALERT_RANK_DECAY = 0.75;
/** A keyword's own history counts once it has this many checks; before that, everyone's. */
export const ALERT_OWN_HISTORY_MIN = 48;
export const ALERT_HISTORY_DAYS = 14;

// ── Shapes ─────────────────────────────────────────────────────────────

export const alertSources = ["google", "x", "search", "news"] as const;
export const alertSource = z.enum(alertSources);
export type AlertSource = z.infer<typeof alertSource>;

export const keywordOrigin = z.enum(["hashtag", "topic", "phrase", "user"]);
export type KeywordOrigin = z.infer<typeof keywordOrigin>;

export const alertActionType = z.enum([
  "email",
  "in_app",
  "suggest_time",
  "tie_in_caption",
  "hold_warning",
]);
export type AlertActionType = z.infer<typeof alertActionType>;

export const ALERT_ACTION_NAMES: Record<AlertActionType, string> = {
  email: "Email me",
  in_app: "Notify me in Forecast",
  suggest_time: "Suggest a new time",
  tie_in_caption: "Draft a caption tied to the trend",
  hold_warning: "Warn me to hold the post",
};

export const alertKeywordInput = z.object({
  keyword: z.string().trim().min(2).max(60),
  origin: keywordOrigin,
});

export const alertTriggerInput = z.object({
  direction: z.enum(["rising", "falling"]),
  threshold: z.number().int().min(0).max(99),
  consecutive: z.number().int().min(1).max(3).default(ALERT_DEFAULT_CONSECUTIVE),
  /** Null: fire once. Otherwise fire again after this many minutes (and a dip below). */
  repeatAfterMinutes: z.number().int().min(60).max(1440).nullable().default(null),
  actions: z
    .array(alertActionType)
    .min(1)
    .refine((a) => new Set(a).size === a.length, "each action once"),
});
export type AlertTriggerInput = z.infer<typeof alertTriggerInput>;

const isoDate = z.iso.datetime({ offset: true });

/** POST /api/posts/:id/alert and PUT /api/alerts/:id. Keywords in rank order (first = 1). */
export const alertInput = z.object({
  keywords: z
    .array(alertKeywordInput)
    .min(1)
    .max(ALERT_MAX_KEYWORDS)
    .refine(
      (ks) => new Set(ks.map((k) => k.keyword.toLowerCase())).size === ks.length,
      "each keyword once",
    ),
  intervalMinutes: z
    .number()
    .int()
    .refine((n) => (ALERT_INTERVALS as readonly number[]).includes(n), "an offered interval"),
  countries: z.array(countryCode).min(1).max(5),
  sources: z.array(alertSource).min(1),
  /** Null: stop when the post goes out. */
  endsAt: isoDate.nullable(),
  triggers: z.array(alertTriggerInput).min(1).max(ALERT_MAX_TRIGGERS),
});
export type AlertInput = z.infer<typeof alertInput>;

export const alertStatus = z.enum(["active", "paused", "ended"]);
export type AlertStatus = z.infer<typeof alertStatus>;

export const alertTrigger = alertTriggerInput.extend({
  id: z.string(),
  lastFiredAt: isoDate.nullable(),
});
export type AlertTrigger = z.infer<typeof alertTrigger>;

/** One keyword's part in a check. */
export const keywordScore = z.object({
  keyword: z.string(),
  rank: z.number().int(),
  score: z.number().int().min(0).max(99),
  country: z.string().nullable(),
  /** The best matching live trend, if any. */
  trend: z
    .object({
      term: z.string(),
      source: z.string(),
      country: z.string(),
      volume: z.number().nullable(),
      fit: z.number(),
    })
    .nullable(),
  /** Percentiles per signal (null when the source was off or had nothing). */
  signals: z.object({
    trend: z.number().nullable(),
    search: z.number().nullable(),
    news: z.number().nullable(),
  }),
  momentum: z.enum(["rising", "steady", "falling"]).nullable(),
});
export type KeywordScore = z.infer<typeof keywordScore>;

export const alertCheck = z.object({
  checkedAt: isoDate,
  score: z.number().int().min(0).max(99),
  keywords: z.array(keywordScore),
  sourcesUsed: z.array(z.string()),
  sensitive: z.boolean(),
  sensitiveReason: z.string().nullable(),
});
export type AlertCheck = z.infer<typeof alertCheck>;

export const alertView = z.object({
  id: z.string(),
  postId: z.string(),
  status: alertStatus,
  endedReason: z.string().nullable(),
  keywords: z.array(
    z.object({ keyword: z.string(), rank: z.number().int(), origin: keywordOrigin }),
  ),
  intervalMinutes: z.number().int(),
  countries: z.array(z.string()),
  sources: z.array(alertSource),
  endsAt: isoDate.nullable(),
  triggers: z.array(alertTrigger),
  lastCheckedAt: isoDate.nullable(),
  nextCheckAt: isoDate.nullable(),
  lastScore: z.number().int().nullable(),
  latest: alertCheck.nullable(),
  createdAt: isoDate,
});
export type AlertView = z.infer<typeof alertView>;

export const alertResponse = z.object({ alert: alertView.nullable() });

/** A post's alert as the Posts list shows it. */
export const alertSummary = z.object({
  status: alertStatus,
  score: z.number().int().nullable(),
  /** When a trigger last fired, if within the last 24 hours. */
  firedAt: isoDate.nullable(),
  topKeyword: z.string().nullable(),
  lastCheckedAt: isoDate.nullable(),
});
export type AlertSummary = z.infer<typeof alertSummary>;

export const alertListItem = z.object({
  id: z.string(),
  postId: z.string(),
  preview: z.string(),
  channel: z.string(),
  service: z.string(),
  dueAt: isoDate.nullable(),
  summary: alertSummary,
});
export const alertsResponse = z.object({ alerts: z.array(alertListItem) });

export const alertSuggestion = z.object({
  keyword: z.string(),
  origin: keywordOrigin,
  /** Already matches a live trend in the user's countries. */
  trending: z.boolean(),
});
export const alertSuggestionsResponse = z.object({ suggestions: z.array(alertSuggestion) });
export type AlertSuggestion = z.infer<typeof alertSuggestion>;

export const alertChecksResponse = z.object({
  checks: z.array(z.object({ checkedAt: isoDate, score: z.number().int() })),
});

export const alertEventKind = z.enum([
  "created",
  "edited",
  "paused",
  "resumed",
  "checked",
  "fired",
  "notified",
  "failed",
  "ended",
]);
export type AlertEventKind = z.infer<typeof alertEventKind>;

export const alertEvent = z.object({
  id: z.string(),
  at: isoDate,
  kind: alertEventKind,
  /** A plain sentence for the feed. */
  summary: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type AlertEvent = z.infer<typeof alertEvent>;
export const alertEventsResponse = z.object({
  events: z.array(alertEvent),
  nextCursor: z.string().nullable(),
});

export const notificationView = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  readAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type NotificationView = z.infer<typeof notificationView>;
export const notificationsResponse = z.object({
  notifications: z.array(notificationView),
  unread: z.number().int(),
});

// ── Jobs ───────────────────────────────────────────────────────────────

export const alertCheckPayload = z.object({ alertId: z.string().min(1) });
export type AlertCheckPayload = z.infer<typeof alertCheckPayload>;

/** One action of a fired trigger, carried out by the Node worker. */
export const alertActionPayload = z.object({
  alertId: z.string().min(1),
  triggerId: z.string().min(1),
  checkedAt: isoDate,
  action: alertActionType,
  score: z.number().int(),
  /** The keyword and trend that moved the score most. */
  keyword: z.string().nullable(),
  trend: z.string().nullable(),
  country: z.string().nullable(),
  sensitiveReason: z.string().nullable(),
});
export type AlertActionPayload = z.infer<typeof alertActionPayload>;

// ── Keyword suggestions (no ML call) ───────────────────────────────────

const STOP = new Set(
  `a about after all also an and any are as at be been but by can do for from get got has have
  how in into is it its just like make more new not now of on one or our out over so some than
  that the their them then there these they this to too up us via was we what when which who
  will with you your today tomorrow week check link bio`.split(/\s+/),
);

/** "#AutumnDrop" → "autumn drop". */
export function splitHashtag(tag: string): string {
  return tag
    .replace(/^#/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .trim();
}

export function postHashtags(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_])#([\p{L}\p{N}_]{2,})/gu)) {
    const k = splitHashtag(m[1] ?? "");
    if (k.length >= 2 && !out.includes(k)) out.push(k);
  }
  return out;
}

/** Frequent content words and two-word phrases from the caption (no hashtags, links or mentions). */
export function postPhrases(text: string, limit = 5): string[] {
  const clean = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[#@][\p{L}\p{N}_]+/gu, " ")
    .toLowerCase();
  const words = clean.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  const content = (w: string) => w.length >= 4 && !STOP.has(w);
  const counts = new Map<string, number>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i] ?? "";
    const next = words[i + 1];
    if (content(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
    if (next && content(w) && content(next)) {
      const pair = `${w} ${next}`;
      counts.set(pair, (counts.get(pair) ?? 0) + 1.5);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k]) => k)
    .slice(0, limit);
}
