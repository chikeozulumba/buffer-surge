// Recorded-shape fixtures for Buffer OAuth and the `account` query, served by
// MSW in tests. No live Buffer calls in tests.
import { HttpResponse, http } from "msw";
import { BUFFER_TOKEN_URL } from "../buffer-oauth.ts";

export const BUFFER_ACCOUNT = {
  id: "65f0c0ffee0000000000abcd",
  email: "ada@example.com",
  name: "Ada Lovelace",
  avatar: "https://cdn.buffer.com/avatars/ada.png",
  timezone: "Europe/London",
};

export const BUFFER_TOKENS = {
  access_token: "buffer-access-token-fixture",
  refresh_token: "buffer-refresh-token-fixture",
  token_type: "Bearer",
  expires_in: 3600,
  scope: "account:read posts:read insights:read offline_access",
};

export type TokenRequest = Record<string, string>;

export function bufferHandlers(
  record: { tokenRequests: TokenRequest[]; graphql: unknown[] },
  account: typeof BUFFER_ACCOUNT = BUFFER_ACCOUNT,
) {
  return [
    http.post(BUFFER_TOKEN_URL, async ({ request }) => {
      const form = Object.fromEntries(new URLSearchParams(await request.text()));
      record.tokenRequests.push(form);
      if (form.code !== "valid-code") {
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }
      return HttpResponse.json(BUFFER_TOKENS);
    }),
    http.post("https://api.buffer.com", async ({ request }) => {
      record.graphql.push(await request.json());
      if (request.headers.get("authorization") !== `Bearer ${BUFFER_TOKENS.access_token}`) {
        return HttpResponse.json({ errors: [{ message: "Unauthorized" }] }, { status: 401 });
      }
      return HttpResponse.json({ data: { account } });
    }),
  ];
}
