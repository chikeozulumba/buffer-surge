import { z } from "zod";
import { countryCode } from "./countries.ts";

/** Users pick between 1 and 5 target countries (any ISO 3166 country; trends are polled for each). */
export const MIN_TARGET_COUNTRIES = 1;
export const MAX_TARGET_COUNTRIES = 5;

export const targetCountries = z
  .array(countryCode)
  .min(MIN_TARGET_COUNTRIES, "Pick at least one country")
  .max(MAX_TARGET_COUNTRIES, `Pick at most ${MAX_TARGET_COUNTRIES} countries`)
  .refine((cs) => new Set(cs).size === cs.length, "Each country once");

export const preferencesResponse = z.object({
  /** Null until the user has picked them (the welcome step). */
  targetCountries: targetCountries.nullable(),
});
export type PreferencesResponse = z.infer<typeof preferencesResponse>;

export const preferencesUpdate = z.object({ targetCountries });
export type PreferencesUpdate = z.infer<typeof preferencesUpdate>;
