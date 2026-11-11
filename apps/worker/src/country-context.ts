import { type Db, schema } from "@surge/db";
import { countryName, NEWS_KEEP_MS } from "@surge/shared";
import { newsLanguageCodes, newsLanguages } from "@surge/shared/country-languages";
import {
  fetchHolidays,
  fetchNews,
  googleNewsProvider,
  type NewsArticle,
  type NewsCategory,
  type NewsProvider,
} from "@surge/sources";
import { and, eq, gte, lt, lte } from "drizzle-orm";

type Deps = { db: Db; fetch?: typeof fetch; now?: () => Date };

/** This year's and next year's public holidays for one country, replacing what was stored. */
export async function refreshHolidays(
  { db, fetch: f, now = () => new Date() }: Deps,
  country: string,
) {
  const at = now();
  const year = at.getUTCFullYear();
  const opts = { ...(f ? { fetch: f } : {}), signal: AbortSignal.timeout(20_000) };
  const days = [
    ...(await fetchHolidays(country, year, opts)),
    ...(await fetchHolidays(country, year + 1, opts)),
  ];
  const h = schema.publicHolidays;
  await db.transaction(async (tx) => {
    await tx
      .delete(h)
      .where(
        and(eq(h.country, country), gte(h.date, `${year}-01-01`), lte(h.date, `${year + 1}-12-31`)),
      );
    // The same name twice on one day (regional duplicates) would break the key.
    const unique = new Map(days.map((d) => [`${d.date}|${d.name}`, d]));
    if (unique.size) {
      await tx.insert(h).values(
        [...unique.values()].map((d) => ({
          country,
          date: d.date,
          name: d.name,
          localName: d.localName,
          national: d.national,
          types: d.types,
          fetchedAt: at,
        })),
      );
    }
  });
  return { country, holidays: days.length };
}

/** GDELT as a news provider (it takes language names, not codes). */
export const gdeltProvider: NewsProvider = {
  id: "gdelt",
  name: "GDELT",
  supports: () => true,
  fetch: ({ country, countryName: name, category, max, fetch: f, signal }) =>
    fetchNews(name, category, {
      max,
      languages: newsLanguages(country),
      ...(f ? { fetch: f } : {}),
      ...(signal ? { signal } : {}),
    }),
};

export const DEFAULT_NEWS_PROVIDERS: readonly NewsProvider[] = [gdeltProvider, googleNewsProvider];

/** Articles per provider and refresh. */
const NEWS_PER_SOURCE = 10;

/**
 * The last 48 hours of one country's political or crisis news, from every
 * provider that covers the country; older than a week is dropped. A provider
 * failing (GDELT is often overloaded) doesn't lose the others' articles; the
 * job fails, and retries, only when they all fail.
 */
export async function refreshNews(
  {
    db,
    fetch: f,
    now = () => new Date(),
    providers = DEFAULT_NEWS_PROVIDERS,
  }: Deps & { providers?: readonly NewsProvider[] },
  country: string,
  category: NewsCategory,
) {
  const at = now();
  const active = providers.filter((p) => p.supports(country));
  const results = await Promise.allSettled(
    active.map((p) =>
      p.fetch({
        country,
        countryName: countryName(country),
        languages: newsLanguageCodes(country),
        category,
        max: NEWS_PER_SOURCE,
        ...(f ? { fetch: f } : {}),
        signal: AbortSignal.timeout(30_000),
      }),
    ),
  );
  const sources: Record<string, number | string> = {};
  const found: { source: string; article: NewsArticle }[] = [];
  results.forEach((r, i) => {
    const id = active[i]?.id ?? "?";
    if (r.status === "fulfilled") {
      sources[id] = r.value.length;
      for (const article of r.value) found.push({ source: id, article });
    } else {
      const err = r.reason instanceof Error ? r.reason : new Error(String(r.reason));
      const cause = (err.cause as { code?: unknown } | undefined)?.code;
      sources[id] = `failed: ${err.message}${typeof cause === "string" ? ` (${cause})` : ""}`;
    }
  });
  if (active.length && results.every((r) => r.status === "rejected")) {
    throw new Error(`every news source failed: ${JSON.stringify(sources)}`);
  }

  const n = schema.newsEvents;
  await db.transaction(async (tx) => {
    if (found.length) {
      await tx
        .insert(n)
        .values(
          found.map(({ source, article: a }) => ({
            source,
            country,
            category,
            title: a.title.slice(0, 300),
            url: a.url,
            domain: a.domain,
            language: a.language,
            seenAt: a.seenAt,
            fetchedAt: at,
          })),
        )
        .onConflictDoNothing({ target: [n.country, n.url] });
    }
    await tx
      .delete(n)
      .where(and(eq(n.country, country), lt(n.seenAt, new Date(at.getTime() - NEWS_KEEP_MS))));
  });
  return { country, category, articles: found.length, sources };
}
