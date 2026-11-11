import { z } from "zod";
import { cleanTitle, redact, validDate } from "./news-common.ts";

// YouTube Data API v3, most popular videos per region:
// https://developers.google.com/youtube/v3/docs/videos/list (chart=mostPopular). 1 quota unit per call.
export const YOUTUBE_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";

const thumb = z.object({ url: z.url() });
const video = z.object({
  id: z.string().min(1),
  snippet: z.object({
    title: z.string(),
    channelTitle: z.string().optional(),
    publishedAt: z.string(),
    thumbnails: z
      .object({
        maxres: thumb.optional(),
        standard: thumb.optional(),
        high: thumb.optional(),
        medium: thumb.optional(),
        default: thumb.optional(),
      })
      .partial()
      .optional(),
  }),
  statistics: z.object({ viewCount: z.string().regex(/^\d+$/).optional() }).optional(),
});
const body = z.object({ items: z.array(z.unknown()) });
const errorBody = z.object({
  error: z.object({ code: z.number().optional(), message: z.string().optional() }),
});

export type YouTubeTrend = {
  videoId: string;
  title: string;
  channel: string;
  views: number | null;
  publishedAt: Date;
  thumbnail: string | null;
};

export class YouTubeTrendingError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "YouTubeTrendingError";
    this.status = status;
  }
}

/** Parse a videos.list response; videos that don't validate are dropped. */
export function parseYouTubeTrending(raw: unknown): YouTubeTrend[] {
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw new YouTubeTrendingError("Not a YouTube videos response");
  return parsed.data.items.flatMap((v) => {
    const r = video.safeParse(v);
    if (!r.success) return [];
    const { snippet, statistics } = r.data;
    const title = cleanTitle(snippet.title);
    const publishedAt = new Date(snippet.publishedAt);
    if (!title || !validDate(publishedAt)) return [];
    const t = snippet.thumbnails;
    const views = statistics?.viewCount === undefined ? null : Number(statistics.viewCount);
    return [
      {
        videoId: r.data.id,
        title,
        channel: cleanTitle(snippet.channelTitle ?? ""),
        views: views !== null && Number.isSafeInteger(views) ? views : null,
        publishedAt,
        thumbnail: (t?.high ?? t?.medium ?? t?.default ?? t?.standard ?? t?.maxres)?.url ?? null,
      },
    ];
  });
}

/** The most popular videos in one region (ISO 3166-1 alpha-2) right now. */
export async function fetchYouTubeTrending(
  regionCode: string,
  {
    apiKey,
    max = 25,
    fetch: f = fetch,
    signal,
  }: { apiKey: string; max?: number; fetch?: typeof fetch; signal?: AbortSignal },
): Promise<YouTubeTrend[]> {
  const params = new URLSearchParams({
    part: "snippet,statistics",
    chart: "mostPopular",
    regionCode: regionCode.toUpperCase(),
    maxResults: String(Math.min(50, Math.max(1, max))),
    key: apiKey,
  });
  const res = await f(`${YOUTUBE_VIDEOS_URL}?${params}`, {
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new YouTubeTrendingError(
      res.ok ? "YouTube returned a non-JSON response" : `YouTube responded ${res.status}`,
      res.status,
    );
  }
  const err = errorBody.safeParse(json);
  if (!res.ok || err.success) {
    // Google's message is enough; never echo the key.
    const message = err.success && err.data.error.message ? err.data.error.message : "";
    const detail = message ? `: ${redact(message, apiKey).slice(0, 160)}` : "";
    const status = res.ok && err.success ? err.data.error.code : res.status;
    throw new YouTubeTrendingError(`YouTube responded ${status ?? res.status}${detail}`, status);
  }
  return parseYouTubeTrending(json).slice(0, max);
}
