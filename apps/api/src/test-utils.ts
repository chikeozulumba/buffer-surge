import { createDb } from "@surge/db";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { onBufferConnected } from "./reconnect.ts";
import type { TrendsDeps } from "./routes/trends.ts";

export const TEST_ORIGIN = "https://localhost:5173";
export const TEST_SECRET = "test-secret-test-secret-test-secret-00";

/** Trends deps for tests that don't exercise Redis. */
export const noTrends: TrendsDeps = {
  getCached: async () => null,
  enqueueKeyword: async () => {},
};

export function createTestApp({
  trends = noTrends,
  refreshForecasts,
  requestSync,
  claimManualSync,
  requestForecast,
  forecastJobState,
  requestAlertCheck,
  emailWebhookSecret,
  integrations,
}: {
  trends?: TrendsDeps;
  refreshForecasts?: (postIds: string[]) => Promise<void>;
  requestSync?: (connectionId: string, jobId: string) => Promise<void>;
  claimManualSync?: import("./routes/sync.ts").ClaimManualSync;
  requestForecast?: (
    payload: import("@surge/shared").ForecastPayload,
    jobId: string,
  ) => Promise<void>;
  forecastJobState?: import("./routes/requests.ts").ForecastJobState;
  requestAlertCheck?: (alertId: string) => Promise<void>;
  emailWebhookSecret?: string;
  integrations?: Omit<
    Parameters<typeof import("./routes/integrations.ts").integrationRoutes>[1],
    "secret" | "baseUrl"
  >;
} = {}) {
  const { db, sql } = createDb(
    process.env.DATABASE_URL ?? "postgres://surge:surge@localhost:5432/surge",
  );
  const auth = createAuth(
    db,
    {
      BETTER_AUTH_SECRET: TEST_SECRET,
      BETTER_AUTH_URL: TEST_ORIGIN,
      BUFFER_CLIENT_ID: "surge-test-client",
      BUFFER_CLIENT_SECRET: "surge-test-secret",
    },
    requestSync ? { onBufferConnected: onBufferConnected(db, requestSync) } : {},
  );
  return {
    app: createApp({
      auth,
      db,
      trends,
      log: false,
      ...(refreshForecasts ? { refreshForecasts } : {}),
      ...(requestSync ? { requestSync } : {}),
      ...(claimManualSync ? { claimManualSync } : {}),
      ...(requestForecast ? { requestForecast } : {}),
      ...(forecastJobState ? { forecastJobState } : {}),
      ...(requestAlertCheck ? { requestAlertCheck } : {}),
      ...(emailWebhookSecret ? { emailWebhookSecret } : {}),
      bufferKeySecret: TEST_SECRET,
      ...(integrations
        ? { integrations: { ...integrations, secret: TEST_SECRET, baseUrl: TEST_ORIGIN } }
        : {}),
    }),
    db,
    sql,
    auth,
  };
}

type TestApp = ReturnType<typeof createApp>;

/** Cookie jar: merges Set-Cookie headers into a Cookie header value. */
export function jar() {
  const cookies = new Map<string, string>();
  return {
    take(res: Response) {
      for (const c of res.headers.getSetCookie()) {
        const [pair = ""] = c.split(";");
        const i = pair.indexOf("=");
        const name = pair.slice(0, i);
        const value = pair.slice(i + 1);
        if (/max-age=0/i.test(c) || value === "") cookies.delete(name);
        else cookies.set(name, value);
      }
    },
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
  };
}

export async function startSignIn(app: TestApp, cookies: ReturnType<typeof jar>) {
  const res = await app.request("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json", origin: TEST_ORIGIN },
    body: JSON.stringify({ provider: "buffer", callbackURL: "/posts", errorCallbackURL: "/login" }),
  });
  if (res.status !== 200) throw new Error(`sign-in start failed: ${res.status}`);
  cookies.take(res);
  const { url } = (await res.json()) as { url: string };
  return new URL(url);
}

/** Run the whole Sign in with Buffer flow (Buffer mocked by MSW) and return the session cookies. */
export async function signIn(app: TestApp) {
  const cookies = jar();
  const authorize = await startSignIn(app, cookies);
  const callback = await app.request(
    `/api/auth/callback/buffer?code=valid-code&state=${authorize.searchParams.get("state")}`,
    { headers: { cookie: cookies.header() } },
  );
  if (callback.status !== 302) throw new Error(`callback failed: ${callback.status}`);
  cookies.take(callback);
  return cookies;
}
