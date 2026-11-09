import type { CountryFact } from "./country-analysis.ts";
import { COUNTRY_FACTS_DATA } from "./country-facts.data.ts";

/**
 * Public country-level indicators from the World Bank (World Development
 * Indicators). They describe each country's population, not the people who
 * see a post: Buffer doesn't report results by country or demographic.
 */
export const COUNTRY_INDICATORS = {
  population: { id: "SP.POP.TOTL", label: "Population", format: "count" },
  femalePct: { id: "SP.POP.TOTL.FE.ZS", label: "Women", format: "percent" },
  under15Pct: { id: "SP.POP.0014.TO.ZS", label: "Aged 0–14", format: "percent" },
  age15to64Pct: { id: "SP.POP.1564.TO.ZS", label: "Aged 15–64", format: "percent" },
  over65Pct: { id: "SP.POP.65UP.TO.ZS", label: "Aged 65+", format: "percent" },
  urbanPct: { id: "SP.URB.TOTL.IN.ZS", label: "Live in cities", format: "percent" },
  internetPct: { id: "IT.NET.USER.ZS", label: "Use the internet", format: "percent" },
  gdpPerCapitaUsd: { id: "NY.GDP.PCAP.CD", label: "GDP per person", format: "usd" },
  unemploymentPct: { id: "SL.UEM.TOTL.ZS", label: "Unemployment", format: "percent" },
  youthUnemploymentPct: {
    id: "SL.UEM.1524.ZS",
    label: "Youth unemployment (15–24)",
    format: "percent",
  },
  gini: { id: "SI.POV.GINI", label: "Income inequality (Gini, 0–100)", format: "index" },
} as const satisfies Record<string, { id: string; label: string; format: CountryFact["format"] }>;

export type CountryIndicator = keyof typeof COUNTRY_INDICATORS;
export type CountryFactsData = Record<
  string,
  Partial<Record<CountryIndicator, readonly [value: number, year: number]>>
>;

/** A country's facts in display order; indicators with no data are left out. */
export function countryFacts(code: string): CountryFact[] {
  const data = COUNTRY_FACTS_DATA[code] ?? {};
  return (Object.keys(COUNTRY_INDICATORS) as CountryIndicator[]).flatMap((key) => {
    const v = data[key];
    if (!v) return [];
    const { label, format } = COUNTRY_INDICATORS[key];
    return [{ key, label, value: v[0], year: v[1], format }];
  });
}
