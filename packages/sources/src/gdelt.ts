import { z } from "zod";

// News from the GDELT 2.0 DOC API (free, no key): https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/
// GDELT asks for at most one request every 5 seconds; it answers faster ones
// with a plain-text notice instead of JSON.
export const GDELT_URL = "https://api.gdeltproject.org/api/v2/doc/doc";

/** GDELT themes for each kind of news Forecast watches. */
export const NEWS_THEMES = {
  politics: ["ELECTION", "PROTEST", "LEGISLATION", "GENERAL_GOVERNMENT"],
  crisis: ["NATURAL_DISASTER", "TERROR", "ARMEDCONFLICT", "KILL", "MANMADE_DISASTER"],
} as const;
export type NewsCategory = keyof typeof NEWS_THEMES;

const article = z.object({
  url: z.url(),
  title: z.string().min(1),
  seendate: z.string().regex(/^\d{8}T\d{6}Z$/),
  domain: z.string(),
  language: z.string(),
});
const body = z.object({ articles: z.array(z.unknown()).optional() });

export type NewsArticle = {
  url: string;
  title: string;
  domain: string;
  language: string;
  seenAt: Date;
};

export class GdeltError extends Error {
  readonly status: number | undefined;
  /** GDELT's rate-limit notice: try again later. */
  readonly rateLimited: boolean;
  constructor(
    message: string,
    { status, rateLimited = false }: { status?: number; rateLimited?: boolean } = {},
  ) {
    super(message);
    this.name = "GdeltError";
    this.status = status;
    this.rateLimited = rateLimited;
  }
}

/** "United Kingdom" → "unitedkingdom": how GDELT names a source country. */
export const gdeltCountry = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

const seen = (s: string) =>
  new Date(
    `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`,
  );

export function parseGdelt(text: string): NewsArticle[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    const limited = /limit requests/i.test(text);
    throw new GdeltError(limited ? "GDELT rate limit" : "GDELT returned a non-JSON response", {
      rateLimited: limited,
    });
  }
  const parsed = body.safeParse(json);
  if (!parsed.success) throw new GdeltError("Not a GDELT article list");
  const out: NewsArticle[] = [];
  for (const a of parsed.data.articles ?? []) {
    const r = article.safeParse(a);
    if (!r.success) continue;
    out.push({
      url: r.data.url,
      title: r.data.title.replace(/\s+/g, " ").trim(),
      domain: r.data.domain,
      language: r.data.language,
      seenAt: seen(r.data.seendate),
    });
  }
  return out;
}

/** The most relevant recent articles from one country's media on one kind of news. */
export async function fetchNews(
  countryName: string,
  category: NewsCategory,
  {
    hours = 48,
    max = 10,
    languages = [],
    fetch: f = fetch,
    signal,
  }: {
    hours?: number;
    max?: number;
    /** GDELT language names ("English"); empty: any language. */
    languages?: string[];
    fetch?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<NewsArticle[]> {
  const themes = NEWS_THEMES[category].map((t) => `theme:${t}`).join(" OR ");
  const langs = languages.length
    ? ` (${languages.map((l) => `sourcelang:${gdeltCountry(l)}`).join(" OR ")})`
    : "";
  const query = `sourcecountry:${gdeltCountry(countryName)} (${themes})${langs}`;
  const params = new URLSearchParams({
    query,
    mode: "artlist",
    format: "json",
    maxrecords: String(max),
    timespan: `${hours}h`,
    sort: "hybridrel",
  });
  const res = await f(`${GDELT_URL}?${params}`, {
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new GdeltError(`GDELT responded ${res.status}`, { status: res.status });
  return parseGdelt(await res.text());
}
