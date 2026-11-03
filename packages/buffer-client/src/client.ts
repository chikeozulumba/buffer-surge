import { z } from "zod";
import { QUERIES, type QueryName, type QueryResult, type QueryVariables } from "./queries.ts";

export const BUFFER_API_URL = "https://api.buffer.com";

export class BufferApiError extends Error {
  readonly status: number | undefined;
  /** GraphQL `extensions.code` of the first error, e.g. UNAUTHENTICATED or RATE_LIMIT_EXCEEDED. */
  readonly code: string | undefined;
  /** Seconds from a 429's Retry-After header. */
  readonly retryAfter: number | undefined;
  constructor(
    message: string,
    opts: {
      status?: number | undefined;
      code?: string | undefined;
      retryAfter?: number | undefined;
    } = {},
  ) {
    super(message);
    this.name = "BufferApiError";
    this.status = opts.status;
    this.code = opts.code;
    this.retryAfter = opts.retryAfter;
  }

  /** The access token was rejected: refresh it and try once more. */
  get isUnauthorized(): boolean {
    return this.status === 401 || this.code === "UNAUTHENTICATED" || this.code === "UNAUTHORIZED";
  }

  get isRateLimited(): boolean {
    return this.status === 429 || this.code === "RATE_LIMIT_EXCEEDED";
  }
}

const graphqlBody = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        message: z.string().optional(),
        extensions: z.object({ code: z.string().optional() }).loose().optional(),
      }),
    )
    .optional(),
});

function retryAfterSeconds(res: Response): number | undefined {
  const v = Number(res.headers.get("retry-after"));
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

export class BufferMutationError extends Error {
  constructor() {
    super("Buffer is read-only for Surge: GraphQL mutations are not allowed");
    this.name = "BufferMutationError";
  }
}

// Strip comments and string literals, then look for a mutation or
// subscription operation anywhere in the document.
export function assertReadOnly(document: string): void {
  const code = document.replace(/#[^\n]*/g, "").replace(/"(?:\\.|[^"\\])*"/g, '""');
  if (/\b(mutation|subscription)\b/i.test(code)) throw new BufferMutationError();
  if (!/^\s*(query\b|\{)/.test(code)) throw new BufferMutationError();
}

export type BufferClientOptions = {
  accessToken: string;
  fetch?: typeof fetch;
  apiUrl?: string;
};

/**
 * Read-only Buffer GraphQL client. It can only send documents from the
 * allow-list in queries.ts, and refuses any mutation.
 */
export function createBufferClient({
  accessToken,
  fetch: f = fetch,
  apiUrl = BUFFER_API_URL,
}: BufferClientOptions) {
  async function query<N extends QueryName>(
    name: N,
    variables: QueryVariables<N> = {} as QueryVariables<N>,
  ): Promise<QueryResult<N>> {
    const entry = QUERIES[name];
    if (!entry) throw new BufferApiError(`Query "${String(name)}" is not in the allow-list`);
    assertReadOnly(entry.document);
    const vars = entry.variables.parse(variables);

    const res = await f(apiUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ query: entry.document, variables: vars }),
    });
    const parsed = graphqlBody.safeParse(await res.json().catch(() => null));
    const errors = parsed.success ? (parsed.data.errors ?? []) : [];
    if (!res.ok || errors.length) {
      const message = errors.length
        ? errors.map((e) => e.message ?? "error").join("; ")
        : `Buffer API responded ${res.status}`;
      throw new BufferApiError(message, {
        status: res.ok ? undefined : res.status,
        code: errors[0]?.extensions?.code,
        retryAfter: retryAfterSeconds(res),
      });
    }
    if (!parsed.success) throw new BufferApiError("Buffer API returned an invalid body");
    return entry.result.parse(parsed.data.data) as QueryResult<N>;
  }

  return { query };
}

export type BufferClient = ReturnType<typeof createBufferClient>;
