import { QUERIES, type QueryName, type QueryResult, type QueryVariables } from "./queries.ts";

export const BUFFER_API_URL = "https://api.buffer.com";

export class BufferApiError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "BufferApiError";
    this.status = status;
  }
}

export class BufferMutationError extends Error {
  constructor() {
    super("Buffer is read-only for Pulse: GraphQL mutations are not allowed");
    this.name = "BufferMutationError";
  }
}

// Strip comments and string literals, then look for a mutation (or
// subscription) operation anywhere in the document.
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
    if (!res.ok) throw new BufferApiError(`Buffer API responded ${res.status}`, res.status);

    const body = (await res.json()) as { data?: unknown; errors?: { message?: string }[] };
    if (body.errors?.length) {
      throw new BufferApiError(body.errors.map((e) => e.message ?? "error").join("; "));
    }
    return entry.result.parse(body.data) as QueryResult<N>;
  }

  return { query };
}

export type BufferClient = ReturnType<typeof createBufferClient>;
