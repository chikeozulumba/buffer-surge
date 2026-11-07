import type { ErrorEvent } from "@sentry/node";
import { describe, expect, it } from "vitest";
import { initSentry, scrubEvent } from "./sentry.ts";

describe("sentry", () => {
  it("is off without SENTRY_DSN", () => {
    expect(initSentry("api", {})).toBe(false);
  });

  it("strips cookies, auth headers, bodies and query strings", () => {
    const event = scrubEvent({
      type: undefined,
      request: {
        url: "https://app.example/api/auth/callback/buffer?code=secret&state=x",
        query_string: "code=secret",
        cookies: { session: "s" },
        data: { text: "post text" },
        headers: { cookie: "session=s", authorization: "Bearer t", "user-agent": "ua" },
      },
    } as ErrorEvent);
    expect(event.request).toEqual({
      url: "https://app.example/api/auth/callback/buffer",
      headers: { "user-agent": "ua" },
    });
  });
});
