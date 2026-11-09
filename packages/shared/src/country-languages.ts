import { COUNTRY_LANGUAGES_DATA } from "./country-languages.data.ts";

export type CountryLanguage = {
  name: string;
  /** Share of the population who speak it, as a first or second language (CLDR). */
  percent: number;
  official: boolean;
};

/** The languages spoken in a country, most widely first (Unicode CLDR). */
export function countryLanguages(code: string): CountryLanguage[] {
  return (COUNTRY_LANGUAGES_DATA[code.toUpperCase()] ?? []).map(([name, percent, official]) => ({
    name,
    percent,
    official,
  }));
}

/** Languages GDELT translates and tags, by CLDR English name. */
const GDELT_LANGUAGES = new Set([
  "Arabic",
  "Bangla",
  "Chinese",
  "Dutch",
  "English",
  "French",
  "German",
  "Hindi",
  "Indonesian",
  "Italian",
  "Japanese",
  "Korean",
  "Polish",
  "Portuguese",
  "Russian",
  "Spanish",
  "Swahili",
  "Swedish",
  "Thai",
  "Turkish",
  "Ukrainian",
  "Vietnamese",
]);

/**
 * Which languages to read a country's news in: English, plus its official
 * languages that GDELT covers (so a French paper in Canada counts, a stray
 * foreign-language site based there doesn't).
 */
export function newsLanguages(code: string): string[] {
  const official = countryLanguages(code)
    .filter((l) => l.official && GDELT_LANGUAGES.has(l.name))
    .map((l) => l.name);
  return [...new Set(["English", ...official])];
}
