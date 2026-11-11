/**
 * Production smoke test: checks a deployed Surge end to end without signing
 * in (that needs a real Buffer account; see the README's checklist).
 *
 *   node scripts/smoke.ts https://surge-web.example.workers.dev
 *
 * Cloudflare Worker (SPA + /api forwarding) → Railway API → Postgres, Redis,
 * Better Auth's Buffer OAuth start. Read-only: it never calls Buffer.
 */

const base = (process.argv[2] ?? "").replace(/\/$/, "");
if (!base.startsWith("https://")) {
  console.error("usage: node scripts/smoke.ts https://<web origin>");
  process.exit(2);
}

type Check = { name: string; run: () => Promise<string | undefined> };
const results: { name: string; ok: boolean; detail: string }[] = [];

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const checks: Check[] = [
  {
    name: "web app loads from the Worker",
    run: async () => {
      const res = await fetch(`${base}/`);
      const html = await res.text();
      assert(res.status === 200, `status ${res.status}`);
      assert(res.headers.get("content-type")?.includes("text/html"), "not HTML");
      assert(html.includes('id="root"'), "no app root");
      return undefined;
    },
  },
  {
    name: "deep links fall back to the SPA",
    run: async () => {
      const res = await fetch(`${base}/posts/00000000-0000-0000-0000-000000000000`);
      assert(res.status === 200, `status ${res.status}`);
      assert((await res.text()).includes('id="root"'), "no app root");
      return undefined;
    },
  },
  {
    name: "Worker forwards /api to the Railway API",
    run: async () => {
      const res = await fetch(`${base}/api/health`);
      assert(res.status === 200, `status ${res.status}`);
      const body = (await res.json()) as { ok?: boolean };
      assert(body.ok === true, "health not ok");
      return undefined;
    },
  },
  {
    name: "API rejects requests without a session",
    run: async () => {
      for (const path of ["/api/posts", "/api/trends?country=US", "/api/exports/forecasts.csv"]) {
        const res = await fetch(`${base}${path}`);
        assert(res.status === 401, `${path}: status ${res.status}`);
      }
      return undefined;
    },
  },
  {
    name: "API reaches Postgres (session lookup)",
    run: async () => {
      const res = await fetch(`${base}/api/auth/get-session`, {
        headers: { cookie: "__Secure-better-auth.session_token=smoke.invalid" },
      });
      assert(res.status === 200, `status ${res.status}`);
      return undefined;
    },
  },
  {
    name: "Sign in with Buffer starts OAuth + PKCE with read-only scopes",
    run: async () => {
      const res = await fetch(`${base}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({
          provider: "buffer",
          callbackURL: "/posts",
          errorCallbackURL: "/login",
        }),
      });
      assert(res.status === 200, `status ${res.status}: ${await res.clone().text()}`);
      const { url } = (await res.json()) as { url: string };
      const auth = new URL(url);
      assert(auth.origin === "https://auth.buffer.com", `authorize URL ${auth.origin}`);
      const p = auth.searchParams;
      assert(
        p.get("redirect_uri") === `${base}/api/auth/callback/buffer`,
        `redirect_uri ${p.get("redirect_uri")} (BETTER_AUTH_URL must be ${base})`,
      );
      assert(
        [
          "account:read posts:read insights:read offline_access",
          "account:read posts:read offline_access",
        ].includes(p.get("scope") ?? ""),
        `scope ${p.get("scope")}`,
      );
      assert(p.get("code_challenge_method") === "S256", "no PKCE S256");
      const cookies = res.headers.getSetCookie();
      assert(
        cookies.some((c) => /secure/i.test(c) && /httponly/i.test(c)),
        "state cookie is not Secure; HttpOnly",
      );
      return `client ${p.get("client_id")}`;
    },
  },
];

for (const c of checks) {
  try {
    const detail = await c.run();
    results.push({ name: c.name, ok: true, detail: detail ?? "" });
  } catch (err) {
    results.push({
      name: c.name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

for (const r of results)
  console.log(`${r.ok ? "✓" : "✗"} ${r.name}${r.detail ? ` (${r.detail})` : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(
  failed
    ? `\n${failed} of ${results.length} checks failed`
    : `\nall ${results.length} checks passed`,
);
process.exit(failed ? 1 : 0);
