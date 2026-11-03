import { Hono } from "hono";

export type ProxyEnv = { Bindings: { API_ORIGIN: string } };

/**
 * Forwards /api/* to the Railway API, keeping method, body, headers and cookies.
 * Set-Cookie headers from the API pass through untouched, so cookies are first-party
 * on the web origin.
 */
export function createProxy() {
  const app = new Hono<ProxyEnv>();

  app.all("/api/*", async (c) => {
    const origin = c.env.API_ORIGIN;
    if (!origin) return c.json({ error: "API_ORIGIN is not configured" }, 500);

    const incoming = new URL(c.req.url);
    const target = new URL(incoming.pathname + incoming.search, origin);

    const headers = new Headers(c.req.raw.headers);
    headers.delete("host");
    headers.set("x-forwarded-host", incoming.host);
    headers.set("x-forwarded-proto", incoming.protocol.replace(":", ""));
    const ip = c.req.header("cf-connecting-ip");
    if (ip) headers.set("x-forwarded-for", ip);

    const method = c.req.method;
    const hasBody = method !== "GET" && method !== "HEAD";
    const res = await fetch(target, {
      method,
      headers,
      body: hasBody ? await c.req.raw.arrayBuffer() : undefined,
      redirect: "manual",
    });
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  });

  return app;
}
