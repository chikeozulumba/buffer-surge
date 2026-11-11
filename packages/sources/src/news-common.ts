import { NewsSourceError } from "./news.ts";

/** Shared helpers for the keyed news providers. Not part of the contract. */

export const cleanTitle = (s: string): string => s.replace(/\s+/g, " ").trim();

/** "https://www.bbc.co.uk/news/x" → "bbc.co.uk"; null when it isn't a URL. */
export function hostOf(url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host || null;
  } catch {
    return null;
  }
}

export const validDate = (d: Date): boolean => !Number.isNaN(d.getTime());

/** YYYY-MM-DD, `days` before now (UTC). */
export const daysAgo = (days: number, now = Date.now()): string =>
  new Date(now - days * 86_400_000).toISOString().slice(0, 10);

const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  en: "English",
  eng: "English",
  english: "English",
  de: "German",
  deu: "German",
  german: "German",
  fr: "French",
  fra: "French",
  french: "French",
  es: "Spanish",
  spa: "Spanish",
  spanish: "Spanish",
  pt: "Portuguese",
  por: "Portuguese",
  portuguese: "Portuguese",
  hi: "Hindi",
  hin: "Hindi",
  hindi: "Hindi",
};

/** "en", "eng" or "english" → "English" (GDELT's naming); unknown codes pass through. */
export const languageName = (code: string): string => LANGUAGE_NAMES[code.toLowerCase()] ?? code;

/** Remove a secret from a message that came back from an API. */
export const redact = (message: string, secret: string): string =>
  secret ? message.split(secret).join("[redacted]") : message;

/**
 * Read a JSON body. On a non-2xx status, or a 2xx body the provider marks as
 * an error, throw NewsSourceError with the provider's own short message (keys
 * redacted), never the request URL.
 */
export async function readJson(
  source: string,
  res: Response,
  { apiKey, errorMessage }: { apiKey: string; errorMessage: (body: unknown) => string | undefined },
): Promise<unknown> {
  const text = await res.text();
  let body: unknown;
  let isJson = true;
  try {
    body = JSON.parse(text);
  } catch {
    isJson = false;
  }
  const detail = isJson ? errorMessage(body) : undefined;
  const suffix = detail ? `: ${redact(detail, apiKey).slice(0, 160)}` : "";
  if (!res.ok)
    throw new NewsSourceError(source, `${source} responded ${res.status}${suffix}`, res.status);
  if (!isJson)
    throw new NewsSourceError(source, `${source} returned a non-JSON response`, res.status);
  if (detail) throw new NewsSourceError(source, `${source} returned an error${suffix}`, res.status);
  return body;
}
