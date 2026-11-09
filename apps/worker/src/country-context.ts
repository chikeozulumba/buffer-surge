import { type Db, schema } from "@surge/db";
import { countryName, NEWS_KEEP_MS } from "@surge/shared";
import { newsLanguages } from "@surge/shared/country-languages";
import { fetchHolidays, fetchNews, type NewsCategory } from "@surge/sources";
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

/** The last 48 hours of one country's political or crisis news; older than a week is dropped. */
export async function refreshNews(
  { db, fetch: f, now = () => new Date() }: Deps,
  country: string,
  category: NewsCategory,
) {
  const at = now();
  const articles = await fetchNews(countryName(country), category, {
    languages: newsLanguages(country),
    ...(f ? { fetch: f } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const n = schema.newsEvents;
  await db.transaction(async (tx) => {
    if (articles.length) {
      await tx
        .insert(n)
        .values(
          articles.map((a) => ({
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
  return { country, category, articles: articles.length };
}
