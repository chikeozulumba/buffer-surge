import { z } from "zod";
import { alertSummary } from "./alerts.ts";
import { forecastMethod } from "./forecasts.ts";

/**
 * How Surge groups Buffer's PostStatus values. Buffer statuses are stored
 * verbatim; anything Surge doesn't know yet lands in "other" rather than
 * failing a sync.
 */
export const POST_STATUS_GROUPS = {
  draft: ["draft", "needs_approval"],
  scheduled: ["scheduled", "sending"],
  sent: ["sent"],
  error: ["error"],
} as const satisfies Record<string, readonly string[]>;

export const postStatusGroup = z.enum(["draft", "scheduled", "sent", "error"]);
export type PostStatusGroup = z.infer<typeof postStatusGroup>;

export function statusGroup(status: string): PostStatusGroup | "other" {
  for (const [group, statuses] of Object.entries(POST_STATUS_GROUPS)) {
    if ((statuses as readonly string[]).includes(status)) return group as PostStatusGroup;
  }
  return "other";
}

// ── Internal API responses (apps/api → apps/web) ──────────────────────

const isoDate = z.iso.datetime({ offset: true });

export const channelSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  displayName: z.string().nullable(),
  service: z.string(),
  avatar: z.string().nullable(),
  isDisconnected: z.boolean(),
});
export type ChannelSummary = z.infer<typeof channelSummary>;

export const postSummary = z.object({
  id: z.uuid(),
  status: z.string(),
  statusGroup: z.enum(["draft", "scheduled", "sent", "error", "other"]),
  text: z.string(),
  service: z.string(),
  channel: channelSummary,
  assetCount: z.number().int(),
  thumbnail: z.string().nullable(),
  /** Up to 8 attachments, for the list's media stack. */
  media: z.array(z.object({ type: z.string(), thumbnail: z.string().nullable() })),
  dueAt: isoDate.nullable(),
  sentAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  /** The latest forecast's day-7 range, for the list's range bars. Null until forecast. */
  forecast: z
    .object({
      p10: z.number(),
      p50: z.number(),
      p90: z.number(),
      metric: z.string(),
      /** What it rests on: "service-prior" is a typical estimate, not yet this channel's. */
      method: forecastMethod.optional().catch(undefined),
    })
    .nullable(),
  /** The post's alert, if it has one (ended ones show for a week). */
  alert: alertSummary.nullable().optional(),
});
export type PostSummary = z.infer<typeof postSummary>;

export const postsQuery = z.object({
  status: postStatusGroup.optional(),
  channelId: z.uuid().optional(),
  /** "1": only posts with a live alert. */
  alerts: z.literal("1").optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type PostsQuery = z.input<typeof postsQuery>;

export const postsResponse = z.object({
  posts: z.array(postSummary),
  nextCursor: z.string().nullable(),
  counts: z.object({
    all: z.number().int(),
    draft: z.number().int(),
    scheduled: z.number().int(),
    sent: z.number().int(),
    error: z.number().int(),
  }),
});
export type PostsResponse = z.infer<typeof postsResponse>;

export const postChange = z.object({
  kind: z.enum(["created", "updated", "deleted"]),
  changedFields: z.array(z.string()),
  detectedAt: isoDate,
});

export const postDetail = postSummary.extend({
  externalLink: z.string().nullable(),
  assets: z.array(
    z.object({
      type: z.string(),
      mimeType: z.string(),
      source: z.string(),
      thumbnail: z.string().nullable(),
    }),
  ),
  tags: z.array(z.object({ id: z.string(), name: z.string() })),
  deletedAt: isoDate.nullable(),
  changes: z.array(postChange),
  /** Who picked the due time: Buffer (queue / posting schedule) or the user. Null if unknown. */
  timeChosenBy: z.enum(["buffer", "user"]).nullable(),
});
export type PostDetail = z.infer<typeof postDetail>;

export const channelsResponse = z.object({ channels: z.array(channelSummary) });

export const syncStatusResponse = z.object({
  status: z.enum(["pending", "ok", "error", "reauth_required"]),
  lastSucceededAt: isoDate.nullable(),
  lastError: z.string().nullable(),
});
export type SyncStatusResponse = z.infer<typeof syncStatusResponse>;
