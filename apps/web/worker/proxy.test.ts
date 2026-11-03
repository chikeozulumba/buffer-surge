import { afterEach, describe, expect, it, vi } from "vitest";
import { createProxy } from "./proxy.ts";

afterEach(() => vi.unstubAllGlobals());

describe("worker proxy", () => {
  it("forwards method, path, query, body and cookies to API_ORIGIN", async () => {
    const fetchMock = vi.fn(
      async (_url: URL, _init: RequestInit) =>
        new Response("ok", { status: 201, headers: { "set-cookie": "a=b; Path=/; HttpOnly" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await createProxy().request(
      "https://app.example.com/api/auth/sign-in/email?x=1",
      {
        method: "POST",
        body: '{"a":1}',
        headers: { cookie: "s=1", "content-type": "application/json" },
      },
      { API_ORIGIN: "https://api.example.com" },
    );

    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toContain("a=b");
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://api.example.com/api/auth/sign-in/email?x=1");
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("cookie")).toBe("s=1");
    expect(headers.get("x-forwarded-host")).toBe("app.example.com");
  });
});
