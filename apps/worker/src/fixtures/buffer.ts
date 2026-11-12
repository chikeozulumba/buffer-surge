// A fake Buffer for tests, served by MSW. Shapes follow Buffer's GraphQL API
// (https://developers.buffer.com/reference.html). Refresh tokens are
// single-use, as in Buffer: reusing one revokes the grant.
import { BUFFER_API_URL, BUFFER_TOKEN_URL } from "@surge/buffer-client";
import { HttpResponse, http } from "msw";

export type FakePost = {
  id: string;
  channelId: string;
  channelService: string;
  status: string;
  text: string;
  dueAt: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
  externalLink: string | null;
  assets: { type: string; mimeType: string; source: string; thumbnail: string | null }[];
  tags: { id: string; name: string }[];
  metrics?: { name: string; type: string; unit: string; value: number }[] | null;
  metricsUpdatedAt?: string | null;
  isCustomScheduled?: boolean;
  shareMode?: string;
};

/** Metrics in the shape Buffer's PostMetric returns (name, type, unit, value). */
export const SENT_METRICS = [
  { name: "impressions", type: "impressions", unit: "count", value: 1840 },
  { name: "reach", type: "reach", unit: "count", value: 1312 },
  { name: "likes", type: "likes", unit: "count", value: 96 },
  { name: "comments", type: "comments", unit: "count", value: 7 },
  { name: "engagementRate", type: "engagementRate", unit: "percentage", value: 5.6 },
];

export const ORG = { id: "org_1", name: "Ada's Studio" };

export const CHANNELS = [
  {
    id: "ch_ig",
    organizationId: ORG.id,
    name: "ada.studio",
    displayName: "Ada Studio",
    service: "instagram",
    avatar: "https://cdn.buffer.com/ch_ig.png",
    timezone: "Europe/London",
    isDisconnected: false,
  },
  {
    id: "ch_li",
    organizationId: ORG.id,
    name: "ada-lovelace",
    displayName: null,
    service: "linkedin",
    avatar: null,
    timezone: "Europe/London",
    isDisconnected: false,
  },
];

const NOW = Date.parse("2026-11-03T12:00:00Z");
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

export function samplePosts(): FakePost[] {
  const base = {
    channelId: "ch_ig",
    channelService: "instagram",
    externalLink: null,
    assets: [],
    tags: [],
  };
  return [
    {
      ...base,
      id: "p_draft",
      status: "draft",
      text: "Draft: autumn collection teaser",
      dueAt: null,
      sentAt: null,
      createdAt: at(-1),
      updatedAt: at(-1),
    },
    {
      ...base,
      id: "p_sched",
      status: "scheduled",
      text: "Launch day! New collection drops at noon",
      dueAt: at(24),
      // Buffer picked this time from the posting schedule.
      isCustomScheduled: false,
      shareMode: "addToQueue",
      sentAt: null,
      createdAt: at(-2),
      updatedAt: at(-2),
      assets: [
        {
          type: "image",
          mimeType: "image/jpeg",
          source: "https://cdn.buffer.com/a.jpg",
          thumbnail: "https://cdn.buffer.com/a_t.jpg",
        },
      ],
      tags: [{ id: "t1", name: "launch" }],
    },
    {
      ...base,
      id: "p_sent",
      channelId: "ch_li",
      channelService: "linkedin",
      status: "sent",
      text: "We're hiring a designer",
      dueAt: at(-30),
      sentAt: at(-30),
      createdAt: at(-48),
      updatedAt: at(-30),
      externalLink: "https://linkedin.com/posts/1",
      metrics: SENT_METRICS,
      metricsUpdatedAt: at(-1),
    },
    {
      ...base,
      id: "p_old",
      channelId: "ch_li",
      channelService: "linkedin",
      status: "sent",
      text: "Throwback to last spring",
      dueAt: at(-24 * 40),
      sentAt: at(-24 * 40),
      createdAt: at(-24 * 41),
      updatedAt: at(-24 * 40),
    },
  ];
}

export const FIXTURE_NOW = new Date(NOW);

export type FakeBuffer = ReturnType<typeof createFakeBuffer>;

export function createFakeBuffer() {
  const state = {
    posts: samplePosts(),
    pageSize: 50,
    /** access token → valid */
    accessTokens: new Set<string>(["at-0"]),
    /** refresh token → not yet used */
    refreshTokens: new Set<string>(["rt-0"]),
    revoked: false,
    issued: 0,
    tokenRequests: [] as Record<string, string>[],
    graphql: [] as { query: string; variables: Record<string, unknown> }[],
    /** The bearer token of each GraphQL request, in order. */
    tokensUsed: [] as string[],
    /** Delay token responses so concurrent refreshes overlap. */
    tokenDelayMs: 0,
    /** Make the SentPostMetrics read fail. */
    metricsFail: false,
  };

  const handlers = [
    http.post(BUFFER_TOKEN_URL, async ({ request }) => {
      const form = Object.fromEntries(new URLSearchParams(await request.text()));
      state.tokenRequests.push(form);
      if (state.tokenDelayMs) await new Promise((r) => setTimeout(r, state.tokenDelayMs));
      const rt = form.refresh_token ?? "";
      if (form.grant_type !== "refresh_token" || state.revoked || !state.refreshTokens.has(rt)) {
        // Reusing a refresh token revokes the grant.
        state.revoked = true;
        state.accessTokens.clear();
        state.refreshTokens.clear();
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }
      state.refreshTokens.delete(rt);
      state.issued++;
      const access = `at-${state.issued}`;
      const refresh = `rt-${state.issued}`;
      state.accessTokens.add(access);
      state.refreshTokens.add(refresh);
      return HttpResponse.json({
        access_token: access,
        refresh_token: refresh,
        expires_in: 3600,
        token_type: "Bearer",
        scope: "account:read posts:read insights:read offline_access",
      });
    }),

    http.post(BUFFER_API_URL, async ({ request }) => {
      const body = (await request.json()) as {
        query: string;
        variables: Record<string, unknown>;
      };
      state.graphql.push(body);
      const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      state.tokensUsed.push(token);
      if (!state.accessTokens.has(token)) {
        return HttpResponse.json(
          { errors: [{ message: "Unauthorized", extensions: { code: "UNAUTHENTICATED" } }] },
          { status: 401 },
        );
      }

      if (body.query.startsWith("query Organizations")) {
        return HttpResponse.json({ data: { account: { organizations: [ORG] } } });
      }
      if (body.query.startsWith("query Channels")) {
        return HttpResponse.json({ data: { channels: CHANNELS } });
      }
      if (body.query.startsWith("query SentPostMetrics")) {
        if (state.metricsFail) {
          return HttpResponse.json({ errors: [{ message: "metrics unavailable" }] });
        }
        const sent = state.posts
          .filter((p) => p.status === "sent")
          .sort((a, b) => (b.dueAt ?? "").localeCompare(a.dueAt ?? ""));
        const after = body.variables.after as string | null | undefined;
        const start = after ? sent.findIndex((p) => p.id === after) + 1 : 0;
        const first = Number(body.variables.first ?? 50);
        const page = sent.slice(start, start + first);
        return HttpResponse.json({
          data: {
            posts: {
              pageInfo: {
                hasNextPage: start + first < sent.length,
                endCursor: page.at(-1)?.id ?? null,
              },
              edges: page.map((p) => ({
                node: {
                  id: p.id,
                  sentAt: p.sentAt,
                  metricsUpdatedAt: p.metricsUpdatedAt ?? null,
                  metrics: p.metrics ?? null,
                },
              })),
            },
          },
        });
      }
      if (body.query.startsWith("query Posts")) {
        const sorted = [...state.posts].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const after = body.variables.after as string | null | undefined;
        const start = after ? sorted.findIndex((p) => p.id === after) + 1 : 0;
        const first = Math.min(Number(body.variables.first ?? 50), state.pageSize);
        const page = sorted.slice(start, start + first);
        return HttpResponse.json({
          data: {
            posts: {
              pageInfo: {
                hasNextPage: start + first < sorted.length,
                endCursor: page.at(-1)?.id ?? null,
              },
              edges: page.map(({ metrics: _m, metricsUpdatedAt: _u, ...node }) => ({ node })),
            },
          },
        });
      }
      return HttpResponse.json({ errors: [{ message: "Unknown query" }] }, { status: 400 });
    }),
  ];

  return { state, handlers };
}
