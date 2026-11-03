import { describe, expect, it, vi } from "vitest";
import { BUFFER_TOKEN_URL, BufferReauthRequiredError, refreshBufferToken } from "./oauth.ts";

const opts = { refreshToken: "rt-1", clientId: "cid", clientSecret: "csecret" };

describe("refreshBufferToken", () => {
  it("posts a refresh_token grant with the client secret in the body", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ access_token: "at-2", refresh_token: "rt-2", expires_in: 3600 }),
    );
    const now = new Date("2026-11-03T12:00:00Z");
    const tokens = await refreshBufferToken({ ...opts, fetch: fetchMock, now: () => now });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(BUFFER_TOKEN_URL);
    const body = Object.fromEntries(
      new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body)),
    );
    expect(body).toEqual({
      grant_type: "refresh_token",
      refresh_token: "rt-1",
      client_id: "cid",
      client_secret: "csecret",
    });
    expect(tokens).toEqual({
      accessToken: "at-2",
      refreshToken: "rt-2",
      accessTokenExpiresAt: new Date("2026-11-03T13:00:00Z"),
      scope: undefined,
    });
  });

  it("asks for a new sign-in when Buffer rejects the refresh token", async () => {
    const fetchMock = vi.fn(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(refreshBufferToken({ ...opts, fetch: fetchMock })).rejects.toThrow(
      BufferReauthRequiredError,
    );
  });

  it("treats other failures as retryable", async () => {
    const fetchMock = vi.fn(async () => new Response("bad gateway", { status: 502 }));
    await expect(refreshBufferToken({ ...opts, fetch: fetchMock })).rejects.toMatchObject({
      name: "BufferTokenError",
      status: 502,
    });
  });
});
