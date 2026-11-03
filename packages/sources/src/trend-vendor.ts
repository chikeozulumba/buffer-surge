import { createHash } from "node:crypto";
import { z } from "zod";

// Keyword interest by country comes from a paid trend vendor behind this
// interface. Until a vendor is chosen and approved, Surge uses the fake
// below: deterministic sample data, never a network call.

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

/** The configured vendor. Only the fake exists until a paid vendor is approved. */
export function createTrendVendor(_config: { apiKey?: string | undefined } = {}): TrendVendor {
  return createFakeTrendVendor();
}
