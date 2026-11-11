import type { SendEmail } from "./alert-actions.ts";

export const RESEND_URL = "https://api.resend.com/emails";

/** Alert emails through Resend's HTTP API (no SDK). */
export function resendSender(apiKey: string, from: string, f: typeof fetch = fetch): SendEmail {
  return async ({ to, subject, text, html }) => {
    const res = await f(RESEND_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok || !body.id) {
      throw new Error(`Resend ${res.status}: ${body.message ?? "no id returned"}`);
    }
    return { id: body.id };
  };
}
