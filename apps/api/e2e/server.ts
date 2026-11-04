/**
 * The API for the Playwright smoke test: the real app, with Buffer's token
 * endpoint and `account` query answered by the same MSW fixtures the API
 * tests use. Never used in production.
 */
import { setupServer } from "msw/node";
import { BUFFER_ACCOUNT, bufferHandlers } from "../src/fixtures/buffer.ts";

export const E2E_ACCOUNT = {
  ...BUFFER_ACCOUNT,
  id: "buf_e2e_smoke",
  email: "smoke@e2e.surge.dev",
  name: "Smoke Tester",
};

const mock = setupServer(...bufferHandlers({ tokenRequests: [], graphql: [] }, E2E_ACCOUNT));
mock.listen({ onUnhandledRequest: "bypass" });

await import("../src/index.ts");
