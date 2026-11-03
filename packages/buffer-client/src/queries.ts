import { z } from "zod";

/**
 * The allow-list: the only GraphQL documents Pulse may send to Buffer.
 * Every entry is a read query. Buffer is read-only for Pulse, so adding a
 * mutation here is a bug (and `assertReadOnly` rejects it at runtime).
 */
export const QUERIES = {
  /** The signed-in Buffer account (scope account:read). */
  account: {
    document: "query Account { account { id email name avatar timezone } }",
    variables: z.object({}).strict(),
    result: z.object({
      account: z.object({
        id: z.string().min(1),
        email: z.string(),
        name: z.string().nullable().optional(),
        avatar: z.string().nullable().optional(),
        timezone: z.string().nullable().optional(),
      }),
    }),
  },
} as const;

export type QueryName = keyof typeof QUERIES;
export type QueryVariables<N extends QueryName> = z.input<(typeof QUERIES)[N]["variables"]>;
export type QueryResult<N extends QueryName> = z.infer<(typeof QUERIES)[N]["result"]>;
