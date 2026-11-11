import type { NewsArticle } from "./gdelt.ts";
import { decode } from "./google-trends-rss.ts";
import { type NewsProvider, NewsSourceError, newsKeywords } from "./news.ts";

// Google News search RSS: a country edition's headlines for a query, free and
// keyless. RSS only, like Trending Now; never scrape news.google.com pages.
// The links are Google News redirects to the publisher's article.
export const GOOGLE_NEWS_RSS_URL = "https://news.google.com/rss/search";

/** Google News editions: country → edition language (`ceid=US:en`). */
export const GOOGLE_NEWS_EDITIONS: Readonly<Record<string, string>> = {
  AE: "ar",
  AR: "es-419",
  AT: "de",
  AU: "en",
  BE: "fr",
  BR: "pt-419",
  CA: "en",
  CH: "de",
  CL: "es-419",
  CO: "es-419",
  CZ: "cs",
  DE: "de",
  EG: "ar",
  ES: "es",
  FR: "fr",
  GB: "en",
  GH: "en",
  GR: "el",
  HK: "zh-Hant",
  ID: "id",
  IE: "en",
  IL: "en",
  IN: "en",
  IT: "it",
  JP: "ja",
  KE: "en",
  KR: "ko",
  MX: "es-419",
  MY: "en",
  NG: "en",
  NL: "nl",
  NO: "no",
  NZ: "en",
  PE: "es-419",
  PH: "en",
  PK: "en",
  PL: "pl",
  PT: "pt-150",
  RO: "ro",
  SA: "ar",
  SE: "sv",
  SG: "en",
  TH: "th",
  TR: "tr",
  TW: "zh-Hant",
  UA: "uk",
  US: "en",
  VN: "vi",
  ZA: "en",
  ZW: "en",
};

const tag = (item: string, name: string) =>
  item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1];

const hostOf = (url: string | undefined) => {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

const LANGUAGE_NAMES = new Intl.DisplayNames(["en"], { type: "language" });

/** Parse a Google News RSS document; items without a title, link or date are dropped. */
export function parseGoogleNewsRss(xml: string, language = "en"): NewsArticle[] {
  const languageName = LANGUAGE_NAMES.of(language) ?? language;
  if (!/<rss[\s>]/.test(xml)) throw new NewsSourceError("google_news", "Not a Google News feed");
  const out: NewsArticle[] = [];
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    const rawTitle = tag(item, "title");
    const link = tag(item, "link");
    const pub = tag(item, "pubDate");
    if (!rawTitle || !link || !pub) continue;
    const seenAt = new Date(decode(pub));
    if (Number.isNaN(seenAt.getTime())) continue;
    const publisher = tag(item, "source");
    const sourceUrl = item.match(/<source\s+url="([^"]+)"/)?.[1];
    let title = decode(rawTitle).replace(/\s+/g, " ");
    // Titles end in " - Publisher"; the publisher is in <source> already.
    const name = publisher ? decode(publisher) : "";
    if (name && title.endsWith(` - ${name}`)) title = title.slice(0, -(name.length + 3)).trim();
    const url = decode(link);
    if (!title || !/^https?:\/\//.test(url)) continue;
    out.push({
      url,
      title,
      domain: hostOf(sourceUrl ? decode(sourceUrl) : undefined) ?? hostOf(url) ?? "news.google.com",
      language: languageName,
      seenAt,
    });
  }
  return out;
}

export const googleNewsProvider: NewsProvider = {
  id: "google_news",
  name: "Google News",
  supports: (country) => country.toUpperCase() in GOOGLE_NEWS_EDITIONS,
  async fetch({ country, category, max, fetch: f = fetch, signal }) {
    const cc = country.toUpperCase();
    const edition = GOOGLE_NEWS_EDITIONS[cc] ?? "en";
    const lang = edition.split("-")[0] ?? "en";
    const words = newsKeywords(category, lang).map((w) => (w.includes(" ") ? `"${w}"` : w));
    const params = new URLSearchParams({
      q: `${words.join(" OR ")} when:2d`,
      hl: edition.includes("-") ? edition : `${edition}-${cc}`,
      gl: cc,
      ceid: `${cc}:${edition}`,
    });
    const res = await f(`${GOOGLE_NEWS_RSS_URL}?${params}`, {
      headers: { accept: "application/rss+xml, application/xml" },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      throw new NewsSourceError("google_news", `Google News responded ${res.status}`, res.status);
    }
    return parseGoogleNewsRss(await res.text(), lang).slice(0, max);
  },
};
