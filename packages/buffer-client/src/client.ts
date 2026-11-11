import { z } from "zod";
import { QUERIES, type QueryName, type QueryResult, type QueryVariables } from "./queries.ts";

export const BUFFER_API_URL = "https://api.buffer.com";

/** Buffer asks every request to identify its app (Terms of Use §6.4). */
export const USER_AGENT = "Forecast/1.0 (+https://postforecast.xyz)";

/** One of Buffer's rate-limit windows (15 min, 24 h, 30 days), from a response's headers. */
export type RateLimitWindow = {
  /** Window length in seconds (900, 86400 or 2592000). */
  window: number;
  quota: number;
  remaining: number;
  /** Seconds until the window resets. */
  resetIn: number;
};

// Fetch joins repeated headers with ", ". Policy names are quoted and have no
// commas; Buffer puts a space after each ";", so trim every part.
function parseStructured(value: string | null): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  if (!value) return out;
  for (const item of value.split(",")) {
    const [name, ...params] = item.split(";").map((p) => p.trim());
    if (!name) continue;
    const fields = new Map<string, string>();
    for (const param of params) {
      const eq = param.indexOf("=");
      if (eq > 0) fields.set(param.slice(0, eq).trim(), param.slice(eq + 1).trim());
    }
    out.set(name.replace(/^"|"$/g, ""), fields);
  }
  return out;
}

/** Buffer's `RateLimit` and `RateLimit-Policy` headers, matched by policy name. */
export function parseRateLimit(headers: Headers): RateLimitWindow[] {
  const live = parseStructured(headers.get("ratelimit"));
  const policies = parseStructured(headers.get("ratelimit-policy"));
  const windows: RateLimitWindow[] = [];
  for (const [name, status] of live) {
    const policy = policies.get(name);
    const window = Number(policy?.get("w"));
    const quota = Number(policy?.get("q"));
    const remaining = Number(status.get("r"));
    const resetIn = Number(status.get("t"));
    if ([window, quota, remaining, resetIn].every(Number.isFinite) && window > 0 && quota > 0) {
      windows.push({ window, quota, remaining, resetIn });
    }
  }
  return windows;
}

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
  /** Called with the rate-limit windows of every response that reports them. */
  onRateLimit?: (windows: RateLimitWindow[]) => void;
};

/**
 * Read-only Buffer GraphQL client. It can only send documents from the
 * allow-list in queries.ts, and refuses any mutation.
 */
export function createBufferClient({
  accessToken,
  fetch: f = fetch,
  apiUrl = BUFFER_API_URL,
  onRateLimit,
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
        "user-agent": USER_AGENT,
      },
      body: JSON.stringify({ query: entry.document, variables: vars }),
    });
    if (onRateLimit) {
      const windows = parseRateLimit(res.headers);
      if (windows.length) onRateLimit(windows);
    }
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
