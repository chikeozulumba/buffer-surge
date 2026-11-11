import { describe, expect, it, vi } from "vitest";
import {
  assertReadOnly,
  BufferMutationError,
  createBufferClient,
  parseRateLimit,
  type RateLimitWindow,
  USER_AGENT,
} from "./client.ts";
import { QUERIES } from "./queries.ts";

describe("allow-list", () => {
  it("contains only read queries", () => {
    for (const [name, q] of Object.entries(QUERIES)) {
      expect(() => assertReadOnly(q.document), name).not.toThrow();
    }
  });
});

describe("assertReadOnly", () => {
  it.each([
    "mutation CreatePost { createPost(input: {}) { id } }",
    "  mutation { deletePost(id: 1) }",
    "query A { account { id } }\nmutation B { x }",
    "subscription S { posts { id } }",
    "MUTATION X { y }",
  ])("rejects %j", (doc) => {
    expect(() => assertReadOnly(doc)).toThrow(BufferMutationError);
  });

  it("accepts queries that only mention the word in strings or comments", () => {
    expect(() =>
      assertReadOnly('query Q { posts(filter: "mutation") { id } } # mutation'),
    ).not.toThrow();
    expect(() => assertReadOnly("{ account { id } }")).not.toThrow();
  });
});

describe("createBufferClient", () => {
  it("sends allow-listed queries with the bearer token and validates the result", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ data: { account: { id: "acc_1", email: "a@b.co", name: "Ada" } } }),
    );
    const client = createBufferClient({ accessToken: "tok", fetch: fetchMock });
    const result = await client.query("account");
    expect(result.account).toMatchObject({ id: "acc_1", name: "Ada" });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
    expect(new Headers(init?.headers).get("user-agent")).toBe(USER_AGENT);
    expect(JSON.parse(String(init?.body)).query).toContain("account");
  });

  it("refuses names outside the allow-list", async () => {
    const client = createBufferClient({ accessToken: "tok", fetch: vi.fn() });
    // @ts-expect-error not an allow-listed query
    await expect(client.query("createPost")).rejects.toThrow(/allow-list/);
  });

  it("surfaces GraphQL errors", async () => {
    const client = createBufferClient({
      accessToken: "tok",
      fetch: vi.fn(async () => Response.json({ errors: [{ message: "Unauthorized" }] })),
    });
    await expect(client.query("account")).rejects.toThrow("Unauthorized");
  });
});

describe("errors", () => {
  it("flags rejected tokens and rate limits", async () => {
    const unauthorized = createBufferClient({
      accessToken: "tok",
      fetch: vi.fn(async () =>
        Response.json({ errors: [{ message: "Unauthorized" }] }, { status: 401 }),
      ),
    });
    await expect(unauthorized.query("account")).rejects.toMatchObject({
      isUnauthorized: true,
      status: 401,
    });

    const limited = createBufferClient({
      accessToken: "tok",
      fetch: vi.fn(async () =>
        Response.json(
          {
            errors: [
              {
                message: "Too many requests from this client. Please try again later.",
                extensions: { code: "RATE_LIMIT_EXCEEDED", window: "15m" },
              },
            ],
          },
          { status: 429, headers: { "retry-after": "120" } },
        ),
      ),
    });
    await expect(limited.query("account")).rejects.toMatchObject({
      isRateLimited: true,
      retryAfter: 120,
      code: "RATE_LIMIT_EXCEEDED",
    });
  });

  it("validates variables against the allow-list entry", async () => {
    const fetchMock = vi.fn();
    const client = createBufferClient({ accessToken: "tok", fetch: fetchMock });
    // @ts-expect-error organizationId is required
    await expect(client.query("channels", {})).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// Buffer sends one RateLimit and one RateLimit-Policy header per window; fetch joins repeats with ", ".
const RATE_HEADERS = {
  ratelimit:
    '"150-in-15min";r=98;t=897, "600-in-1day"; r=598; t=86397, "3000-in-30days";r=2969;t=696980',
  "ratelimit-policy":
    '"150-in-15min";q=150;w=900;pk=:ZjJj:, "600-in-1day"; q=600; w=86400; pk=:ZjJj:, "3000-in-30days";q=3000;w=2592000;pk=:ZjJj:',
};

describe("rate-limit headers", () => {
  it("parses every window, with or without spaces after ';'", () => {
    expect(parseRateLimit(new Headers(RATE_HEADERS))).toEqual([
      { window: 900, quota: 150, remaining: 98, resetIn: 897 },
      { window: 86400, quota: 600, remaining: 598, resetIn: 86397 },
      { window: 2592000, quota: 3000, remaining: 2969, resetIn: 696980 },
    ]);
  });

  it("ignores missing or malformed headers", () => {
    expect(parseRateLimit(new Headers())).toEqual([]);
    expect(parseRateLimit(new Headers({ ratelimit: '"x";r=1;t=2' }))).toEqual([]);
  });

  it("reports them on every response, errors included", async () => {
    const seen: RateLimitWindow[][] = [];
    const client = createBufferClient({
      accessToken: "tok",
      onRateLimit: (w) => seen.push(w),
      fetch: vi.fn(async () =>
        Response.json(
          { errors: [{ message: "slow down", extensions: { code: "RATE_LIMIT_EXCEEDED" } }] },
          { status: 429, headers: { ...RATE_HEADERS, "retry-after": "30" } },
        ),
      ),
    });
    await expect(client.query("account")).rejects.toMatchObject({
      isRateLimited: true,
      retryAfter: 30,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]?.remaining).toBe(98);
  });
});

describe("bufferScopes", () => {
  it("drops only insights:read when insights is off", async () => {
    const { bufferScopes } = await import("./oauth.ts");
    expect(bufferScopes({ insights: true })).toEqual([
      "account:read",
      "posts:read",
      "insights:read",
      "offline_access",
    ]);
    expect(bufferScopes({ insights: false })).toEqual([
      "account:read",
      "posts:read",
      "offline_access",
    ]);
  });
});
