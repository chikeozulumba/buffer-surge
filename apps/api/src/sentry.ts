import * as Sentry from "@sentry/node";

/**
 * Error tracking, on only when SENTRY_DSN is set (production). No request
 * bodies, cookies or auth headers are sent: post text and Buffer tokens stay
 * out of Sentry.
 */
export function initSentry(service: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!env.SENTRY_DSN) return false;
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.RAILWAY_ENVIRONMENT_NAME ?? env.NODE_ENV ?? "development",
    ...(env.RAILWAY_GIT_COMMIT_SHA ? { release: env.RAILWAY_GIT_COMMIT_SHA } : {}),
    serverName: service,
    // Sentry 11: no user info, cookies, headers, query strings or bodies.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    tracesSampleRate: 0,
    beforeSend: scrubEvent,
  });
  Sentry.setTag("service", service);
  return true;
}

/** Drop anything request-shaped that could carry cookies, tokens, OAuth codes or post text. */
export function scrubEvent<E extends Sentry.ErrorEvent>(event: E): E {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    if (event.request.headers) {
      delete event.request.headers.cookie;
      delete event.request.headers.authorization;
    }
    if (event.request.url) event.request.url = event.request.url.replace(/\?.*$/, "");
  }
  return event;
}

export const captureError = (err: unknown, context?: Record<string, unknown>) => {
  Sentry.captureException(err, context ? { extra: context } : undefined);
};
