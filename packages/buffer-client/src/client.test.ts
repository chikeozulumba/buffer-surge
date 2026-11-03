import { describe, expect, it, vi } from "vitest";
import { assertReadOnly, BufferMutationError, createBufferClient } from "./client.ts";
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
