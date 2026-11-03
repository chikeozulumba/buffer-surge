import { createAuthClient } from "better-auth/react";

// Same origin: the Worker forwards /api/* to the API, so auth cookies are first-party.
export const authClient = createAuthClient({ baseURL: window.location.origin });

export type SessionData = typeof authClient.$Infer.Session;
