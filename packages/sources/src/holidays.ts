import { z } from "zod";

// Public holidays from Nager.Date (free, no key): https://date.nager.at/Api
export const NAGER_URL = "https://date.nager.at/api/v3/PublicHolidays";

const nagerHoliday = z.object({
  date: z.iso.date(),
  localName: z.string(),
  name: z.string().min(1),
  global: z.boolean(),
  types: z.array(z.string()).default([]),
});

export type PublicHoliday = {
  date: string;
  name: string;
  localName: string;
  /** Nationwide (false: only some regions). */
  national: boolean;
  types: string[];
};

export class HolidaysError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "HolidaysError";
    this.status = status;
  }
}

export function parseHolidays(body: unknown): PublicHoliday[] {
  if (!Array.isArray(body)) throw new HolidaysError("Not a holidays list");
  return body.flatMap((h) => {
    const r = nagerHoliday.safeParse(h);
    return r.success
      ? [
          {
            date: r.data.date,
            name: r.data.name,
            localName: r.data.localName,
            national: r.data.global,
            types: r.data.types,
          },
        ]
      : [];
  });
}

/**
 * A country's public holidays for one year. Nager.Date covers about 120
 * countries; for the rest it answers 404, returned here as an empty list.
 */
export async function fetchHolidays(
  country: string,
  year: number,
  { fetch: f = fetch, signal }: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<PublicHoliday[]> {
  const res = await f(`${NAGER_URL}/${year}/${encodeURIComponent(country.toUpperCase())}`, {
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (res.status === 404 || res.status === 204) return [];
  if (!res.ok) throw new HolidaysError(`Nager.Date responded ${res.status}`, res.status);
  return parseHolidays(await res.json());
}
