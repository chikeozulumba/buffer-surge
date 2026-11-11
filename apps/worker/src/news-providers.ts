import {
  createEventRegistryProvider,
  createGnewsProvider,
  createGuardianProvider,
  createNewsDataProvider,
  createNytProvider,
  type NewsProvider,
} from "@surge/sources";
import { DEFAULT_NEWS_PROVIDERS } from "./country-context.ts";
import type { Env } from "./env.ts";

/** GDELT and Google News always; each keyed news API once its key is set. */
export function newsProvidersFromEnv(env: Env): NewsProvider[] {
  const keyed: [string | undefined, (apiKey: string) => NewsProvider][] = [
    [env.GUARDIAN_API_KEY, (apiKey) => createGuardianProvider({ apiKey })],
    [env.NYT_API_KEY, (apiKey) => createNytProvider({ apiKey })],
    [env.NEWSDATA_API_KEY, (apiKey) => createNewsDataProvider({ apiKey })],
    [env.GNEWS_API_KEY, (apiKey) => createGnewsProvider({ apiKey })],
    [env.EVENT_REGISTRY_API_KEY, (apiKey) => createEventRegistryProvider({ apiKey })],
  ];
  return [...DEFAULT_NEWS_PROVIDERS, ...keyed.flatMap(([key, make]) => (key ? [make(key)] : []))];
}
