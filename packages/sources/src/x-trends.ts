import { z } from "zod";

// X API v2 trends by location: https://docs.x.com/x-api/trends/get-trends-by-woeid
// App-only Bearer token (X_BEARER_TOKEN). Read-only; billed per read.
export const X_TRENDS_URL = "https://api.x.com/2/trends/by/woeid";

const xTrend = z.object({
  trend_name: z.string().min(1),
  tweet_count: z.number().int().nonnegative().optional(),
});
const xTrendsBody = z.object({ data: z.array(z.unknown()).optional() });

export type XTrend = { name: string; postCount: number | null };

export class XTrendsError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "XTrendsError";
    this.status = status;
  }
}

/** Parse a trends response; entries that don't validate are dropped. */
export function parseXTrends(body: unknown): XTrend[] {
  const parsed = xTrendsBody.safeParse(body);
  if (!parsed.success) throw new XTrendsError("Not an X trends response");
  return (parsed.data.data ?? []).flatMap((t) => {
    const r = xTrend.safeParse(t);
    return r.success
      ? [{ name: r.data.trend_name.trim(), postCount: r.data.tweet_count ?? null }]
      : [];
  });
}

/** Fetch the current trends for one WOEID (a country's id in X's location list). */
export async function fetchXTrends(
  woeid: number,
  {
    bearerToken,
    max = 30,
    fetch: f = fetch,
    signal,
  }: { bearerToken: string; max?: number; fetch?: typeof fetch; signal?: AbortSignal },
): Promise<XTrend[]> {
  const params = new URLSearchParams({
    max_trends: String(Math.min(50, Math.max(1, max))),
    "trend.fields": "trend_name,tweet_count",
  });
  const res = await f(`${X_TRENDS_URL}/${woeid}?${params}`, {
    headers: { authorization: `Bearer ${bearerToken}`, accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    // Never echo the token; the status and X's short title are enough.
    let title = "";
    try {
      const b = (await res.json()) as { title?: unknown; detail?: unknown };
      title = typeof b.title === "string" ? `: ${b.title.slice(0, 120)}` : "";
    } catch {}
    throw new XTrendsError(`X trends responded ${res.status}${title}`, res.status);
  }
  return parseXTrends(await res.json());
}
