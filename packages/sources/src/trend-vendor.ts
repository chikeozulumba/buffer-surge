import { createHash } from "node:crypto";
import { z } from "zod";

// Keyword interest by country comes from a paid trend vendor behind this
// interface: DataForSEO when its login is set, otherwise the fake below
// (deterministic sample data, never a network call).

export const interestPoint = z.object({
  ts: z.date(),
  /** Relative search interest, 0–100 (100 = the peak in the window). */
  value: z.number().min(0).max(100),
});

export const keywordInterest = z.object({
  term: z.string().min(1),
  country: z.string().length(2),
  vendor: z.string().min(1),
  /** True when the numbers are sample data, so the UI can say so. */
  sample: z.boolean(),
  points: z.array(interestPoint),
  fetchedAt: z.date(),
});
export type KeywordInterest = z.infer<typeof keywordInterest>;

export interface TrendVendor {
  readonly name: string;
  /** Hourly interest for `term` in `country` over the last `hours` hours. */
  keywordInterest(
    term: string,
    country: string,
    opts?: { hours?: number; signal?: AbortSignal },
  ): Promise<KeywordInterest>;
}

/** Lowercase, trimmed, single-spaced: the key a term is cached and stored under. */
export const normalizeTerm = (term: string) =>
  term.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Fake vendor: a smooth, repeatable curve per term and country, with a daily
 * rhythm and a recent bump, so charts and caching can be built and tested
 * without a vendor key.
 */
export function createFakeTrendVendor({ now = () => new Date() } = {}): TrendVendor {
  return {
    name: "fake",
    async keywordInterest(term, country, { hours = 7 * 24 } = {}) {
      const key = `${normalizeTerm(term)}|${country.toUpperCase()}`;
      const seed = createHash("sha256").update(key).digest();
      const phase = (seed[0] ?? 0) / 255;
      const base = 20 + ((seed[1] ?? 0) / 255) * 30;
      const bump = 20 + ((seed[2] ?? 0) / 255) * 40;
      const end = new Date(now());
      end.setUTCMinutes(0, 0, 0);

      const raw = Array.from({ length: hours }, (_, i) => {
        const t = i / Math.max(hours - 1, 1);
        const daily = Math.sin((i / 24 + phase) * 2 * Math.PI) * 10;
        const recent = bump * Math.exp(-(((1 - t) * 8) ** 2));
        return Math.max(0, base + daily + recent);
      });
      const peak = Math.max(...raw, 1);
      return {
        term,
        country: country.toUpperCase(),
        vendor: "fake",
        sample: true,
        fetchedAt: now(),
        points: raw.map((v, i) => ({
          ts: new Date(end.getTime() - (hours - 1 - i) * 3_600_000),
          value: Math.round((v / peak) * 100),
        })),
      };
    },
  };
}

// DataForSEO's Google Trends endpoint (pay-as-you-go, billed per request):
// https://docs.dataforseo.com/v3/keywords_data/google_trends/explore/live/
export const DATAFORSEO_TRENDS_URL =
  "https://api.dataforseo.com/v3/keywords_data/google_trends/explore/live";

const dfsPoint = z.object({
  timestamp: z.number().int(),
  missing_data: z.boolean().optional(),
  values: z.array(z.number().nullable()),
});
const dfsResponse = z.object({
  status_code: z.number().int(),
  status_message: z.string(),
  tasks: z
    .array(
      z.object({
        status_code: z.number().int(),
        status_message: z.string(),
        result: z
          .array(
            z.object({
              items: z
                .array(z.object({ type: z.string(), data: z.array(z.unknown()).optional() }))
                .nullable()
                .optional(),
            }),
          )
          .nullable()
          .optional(),
      }),
    )
    .default([]),
});

export class TrendVendorError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "TrendVendorError";
    this.status = status;
  }
}

/** The narrowest preset DataForSEO offers that covers `hours`. */
export function dataForSeoRange(hours: number): string {
  if (hours <= 4) return "past_4_hours";
  if (hours <= 24) return "past_day";
  if (hours <= 7 * 24) return "past_7_days";
  if (hours <= 30 * 24) return "past_30_days";
  return "past_90_days";
}

/** Interest over time from a DataForSEO explore response; gaps are left out. */
export function parseDataForSeo(body: unknown): { ts: Date; value: number }[] {
  const r = dfsResponse.safeParse(body);
  if (!r.success) throw new TrendVendorError("Not a DataForSEO response");
  if (r.data.status_code !== 20000) {
    throw new TrendVendorError(`DataForSEO: ${r.data.status_message}`, r.data.status_code);
  }
  const task = r.data.tasks[0];
  if (!task) throw new TrendVendorError("DataForSEO returned no task");
  if (task.status_code !== 20000) {
    throw new TrendVendorError(`DataForSEO: ${task.status_message}`, task.status_code);
  }
  const graph = (task.result ?? [])
    .flatMap((res) => res.items ?? [])
    .find((i) => i.type === "google_trends_graph");
  return (graph?.data ?? []).flatMap((d) => {
    const p = dfsPoint.safeParse(d);
    const v = p.success ? p.data.values[0] : null;
    if (!p.success || p.data.missing_data || v === null || v === undefined) return [];
    return [{ ts: new Date(p.data.timestamp * 1000), value: Math.max(0, Math.min(100, v)) }];
  });
}

const regionName = new Intl.DisplayNames(["en"], { type: "region" });

/**
 * Google search interest for one keyword in one country, through DataForSEO
 * (HTTP Basic auth with the account's API login and password).
 */
export function createDataForSeoVendor({
  login,
  password,
  fetch: f = fetch,
  now = () => new Date(),
}: {
  login: string;
  password: string;
  fetch?: typeof fetch;
  now?: () => Date;
}): TrendVendor {
  const auth = `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}`;
  return {
    name: "dataforseo",
    async keywordInterest(term, country, { hours = 7 * 24, signal } = {}) {
      const code = country.toUpperCase();
      // Characters DataForSEO rejects in keywords.
      const keyword = term
        .replace(/[<>|"\-+=~!:*()[\]{}]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 100);
      const res = await f(DATAFORSEO_TRENDS_URL, {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify([
          {
            keywords: [keyword],
            location_name: regionName.of(code) ?? code,
            time_range: dataForSeoRange(hours),
            item_types: ["google_trends_graph"],
          },
        ]),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw new TrendVendorError(`DataForSEO responded ${res.status}`, res.status);
      const points = parseDataForSeo(await res.json());
      return {
        term,
        country: code,
        vendor: "dataforseo",
        sample: false,
        fetchedAt: now(),
        points,
      };
    },
  };
}

/** The configured vendor: DataForSEO when its login is set, else the fake's sample data. */
export function createTrendVendor(
  config: { dataForSeo?: { login?: string | undefined; password?: string | undefined } } = {},
): TrendVendor {
  const { login, password } = config.dataForSeo ?? {};
  if (login && password) return createDataForSeoVendor({ login, password });
  return createFakeTrendVendor();
}
