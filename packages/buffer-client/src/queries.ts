import { z } from "zod";

// Buffer GraphQL API: https://developers.buffer.com/reference.html

/** Buffer DateTime: an ISO 8601 string. */
const dateTime = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "invalid DateTime");

const cursor = z.string().min(1);

export const bufferPost = z.object({
  id: z.string().min(1),
  channelId: z.string().min(1),
  channelService: z.string().min(1),
  // PostStatus: draft, needs_approval, scheduled, sending, sent, error. Kept as
  // a string so a status Buffer adds later doesn't fail the whole sync.
  status: z.string().min(1),
  text: z.string(),
  dueAt: dateTime.nullable().optional(),
  sentAt: dateTime.nullable().optional(),
  createdAt: dateTime,
  updatedAt: dateTime,
  externalLink: z.string().nullable().optional(),
  /** True when the user picked the time; false when Buffer did (queue / posting schedule). */
  isCustomScheduled: z.boolean().nullable().optional(),
  /** How it was scheduled: addToQueue, shareNext, shareNow, customScheduled, … */
  shareMode: z.string().nullable().optional(),
  assets: z
    .array(
      z.object({
        type: z.string(),
        mimeType: z.string(),
        source: z.string(),
        thumbnail: z.string().nullable().optional(),
      }),
    )
    .default([]),
  tags: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});
export type BufferPost = z.infer<typeof bufferPost>;

export const bufferChannel = z.object({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  name: z.string(),
  displayName: z.string().nullable().optional(),
  service: z.string().min(1),
  avatar: z.string().nullable().optional(),
  timezone: z.string().nullable().optional(),
  isDisconnected: z.boolean().default(false),
});
export type BufferChannel = z.infer<typeof bufferChannel>;

export const bufferPostMetric = z.object({
  name: z.string().min(1),
  type: z.string(),
  unit: z.string(),
  value: z.number(),
});

export const bufferSentPostMetrics = z.object({
  id: z.string().min(1),
  sentAt: dateTime.nullable().optional(),
  metricsUpdatedAt: dateTime.nullable().optional(),
  metrics: z.array(bufferPostMetric).nullable().optional(),
});
export type BufferSentPostMetrics = z.infer<typeof bufferSentPostMetrics>;

/** Page size for `posts`; kept small enough to stay far under Buffer's query complexity limit. */
export const POSTS_PAGE_SIZE = 50;

/**
 * The allow-list: the only GraphQL documents Surge may send to Buffer.
 * Every entry is a read query. Buffer is read-only for Surge, so adding a
 * mutation here is a bug (and `assertReadOnly` rejects it at runtime).
 */
export const QUERIES = {
  /** The signed-in Buffer account (scope account:read). */
  account: {
    document: "query Account { account { id email name avatar timezone } }",
    variables: z.object({}).strict(),
    result: z.object({
      account: z.object({
        id: z.string().min(1),
        email: z.string(),
        name: z.string().nullable().optional(),
        avatar: z.string().nullable().optional(),
        timezone: z.string().nullable().optional(),
      }),
    }),
  },

  /** Organizations the account belongs to (scope account:read). */
  organizations: {
    document: "query Organizations { account { organizations { id name } } }",
    variables: z.object({}).strict(),
    result: z.object({
      account: z.object({
        organizations: z.array(z.object({ id: z.string().min(1), name: z.string() })),
      }),
    }),
  },

  /** Channels in one organization (scope account:read). */
  channels: {
    document: `query Channels($organizationId: OrganizationId!) {
  channels(input: { organizationId: $organizationId }) {
    id organizationId name displayName service avatar timezone isDisconnected
  }
}`,
    variables: z.object({ organizationId: z.string().min(1) }).strict(),
    result: z.object({ channels: z.array(bufferChannel) }),
  },

  /**
   * One page of posts in an organization, newest first, every status
   * (drafts, scheduled, sent, failed) (scope posts:read).
   */
  posts: {
    document: `query Posts($organizationId: OrganizationId!, $first: Int!, $after: String) {
  posts(
    first: $first
    after: $after
    input: { organizationId: $organizationId, sort: [{ field: createdAt, direction: desc }] }
  ) {
    pageInfo { hasNextPage endCursor }
    edges {
      node {
        id channelId channelService status text dueAt sentAt createdAt updatedAt externalLink
        isCustomScheduled shareMode
        assets { type mimeType source thumbnail }
        tags { id name }
      }
    }
  }
}`,
    variables: z
      .object({
        organizationId: z.string().min(1),
        first: z.number().int().min(1).max(100).default(POSTS_PAGE_SIZE),
        after: cursor.nullable().optional(),
      })
      .strict(),
    result: z.object({
      posts: z.object({
        pageInfo: z.object({
          hasNextPage: z.boolean(),
          endCursor: cursor.nullable().optional(),
        }),
        edges: z.array(z.object({ node: bufferPost })),
      }),
    }),
  },

  /**
   * Metrics of sent posts in an organization, most recently due first, so a
   * reader can stop once it's past the 8-day snapshot window. Buffer returns
   * metrics only to a personal API key (insightsRead), not to app clients.
   */
  sentPostMetrics: {
    document: `query SentPostMetrics($organizationId: OrganizationId!, $first: Int!, $after: String) {
  posts(
    first: $first
    after: $after
    input: {
      organizationId: $organizationId
      filter: { status: [sent] }
      sort: [{ field: dueAt, direction: desc }]
    }
  ) {
    pageInfo { hasNextPage endCursor }
    edges { node { id sentAt metricsUpdatedAt metrics { name type unit value } } }
  }
}`,
    variables: z
      .object({
        organizationId: z.string().min(1),
        first: z.number().int().min(1).max(100).default(POSTS_PAGE_SIZE),
        after: cursor.nullable().optional(),
      })
      .strict(),
    result: z.object({
      posts: z.object({
        pageInfo: z.object({
          hasNextPage: z.boolean(),
          endCursor: cursor.nullable().optional(),
        }),
        edges: z.array(z.object({ node: bufferSentPostMetrics })),
      }),
    }),
  },
} as const;

export type QueryName = keyof typeof QUERIES;
export type QueryVariables<N extends QueryName> = z.input<(typeof QUERIES)[N]["variables"]>;
export type QueryResult<N extends QueryName> = z.infer<(typeof QUERIES)[N]["result"]>;
