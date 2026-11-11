import type { NewsArticle, NewsCategory } from "./gdelt.ts";

/**
 * A news source for the country context: recent politics or crisis
 * headlines from one country's media. GDELT is one; Google News RSS and the
 * keyed APIs (Guardian, NYT, NewsData, GNews, Event Registry) are others.
 * The worker asks every provider that supports a country and stores what
 * any of them return, so one source being down doesn't empty the list.
 */
export type NewsQuery = {
  /** ISO 3166-1 alpha-2, e.g. "US". */
  country: string;
  /** English country name, e.g. "United States". */
  countryName: string;
  /** ISO 639-1 language codes to read in, most important first, e.g. ["en", "es"]. */
  languages: string[];
  category: NewsCategory;
  /** Most articles to return. */
  max: number;
  fetch?: typeof fetch;
  signal?: AbortSignal;
};

export type NewsProvider = {
  /** Stored in news_events.source, e.g. "google_news". */
  id: string;
  /** Shown to people, e.g. "Google News". */
  name: string;
  /** Whether it covers this country (some only cover a few editions). */
  supports(country: string): boolean;
  fetch(query: NewsQuery): Promise<NewsArticle[]>;
};

export class NewsSourceError extends Error {
  readonly source: string;
  readonly status: number | undefined;
  constructor(source: string, message: string, status?: number) {
    super(message);
    this.name = "NewsSourceError";
    this.source = source;
    this.status = status;
  }
}

/**
 * Search words per category and language, for sources that search by
 * keyword rather than by topic. A language without a list falls back to English.
 */
export const NEWS_KEYWORDS: Readonly<Record<NewsCategory, Readonly<Record<string, string[]>>>> = {
  politics: {
    en: ["election", "protest", "parliament", "government", "president", "minister", "senate"],
    de: ["Wahl", "Protest", "Bundestag", "Regierung", "Kanzler", "Minister"],
    fr: ["élection", "manifestation", "parlement", "gouvernement", "président", "ministre"],
    es: ["elecciones", "protesta", "congreso", "gobierno", "presidente", "ministro"],
    pt: ["eleição", "protesto", "congresso", "governo", "presidente", "ministro"],
  },
  crisis: {
    en: ["earthquake", "flood", "wildfire", "hurricane", "shooting", "attack", "explosion"],
    de: ["Erdbeben", "Hochwasser", "Waldbrand", "Sturm", "Schüsse", "Anschlag", "Explosion"],
    fr: ["séisme", "inondation", "incendie", "tempête", "fusillade", "attentat", "explosion"],
    es: ["terremoto", "inundación", "incendio", "huracán", "tiroteo", "atentado", "explosión"],
    pt: ["terremoto", "enchente", "incêndio", "furacão", "tiroteio", "ataque", "explosão"],
  },
};

export const newsKeywords = (category: NewsCategory, language: string): string[] =>
  NEWS_KEYWORDS[category][language] ?? NEWS_KEYWORDS[category].en ?? [];

/** Read a JSON body, or fail with the status and nothing secret (keys travel in URLs). */
export async function jsonOrThrow(source: string, res: Response): Promise<unknown> {
  if (!res.ok) throw new NewsSourceError(source, `${source} responded ${res.status}`, res.status);
  try {
    return await res.json();
  } catch {
    throw new NewsSourceError(source, `${source} returned a non-JSON response`, res.status);
  }
}
