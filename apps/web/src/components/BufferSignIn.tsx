import { button } from "@surge/ui";
import { useState } from "react";
import { toast } from "@/components/ui/sonner";
import { authClient } from "@/lib/auth-client";
import { Spinner } from "./ui";

/** Buffer's logomark (stacked layers, from Simple Icons), in the current text colour. */
export function BufferMark({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M1.371 5.476L11.943 0l10.686 5.476-10.686 5.495zm3.36 4.81l7.212 3.547 7.288-3.547 3.398 1.655-10.686 5.202L1.371 11.94zm0 6.171l7.212 3.911 7.288-3.91 3.398 1.815L11.943 24 1.371 18.273z" />
    </svg>
  );
}

// Starts "Sign in with Buffer": the API redirects to Buffer's consent screen
// (read-only scopes), then back to /api/auth/callback/buffer, which creates
// the session and lands on `callbackURL`. The first sign-in creates the
// Surge account.
export function BufferSignInButton({ redirectTo = "/posts" }: { redirectTo?: string }) {
  const [busy, setBusy] = useState(false);

  async function signIn() {
    setBusy(true);
    const { error } = await authClient.signIn.social({
      provider: "buffer",
      callbackURL: redirectTo,
      errorCallbackURL: "/login",
    });
    // On success the browser is already navigating to Buffer.
    if (error) {
      setBusy(false);
      toast.error("Couldn't reach Buffer", {
        description: error.message ?? "Try again in a moment.",
      });
    }
  }

  return (
    <button
      className={button({ variant: "primary", size: "lg", block: true })}
      disabled={busy}
      onClick={signIn}
      type="button"
    >
      {busy ? (
        <Spinner />
      ) : (
        <>
          <BufferMark />
          Sign in with Buffer
        </>
      )}
    </button>
  );
}

// Better Auth sends errors back as ?error=<code> on the errorCallbackURL.
const ERRORS: Record<string, string> = {
  access_denied: "You cancelled on Buffer, so Forecast wasn't connected.",
  state_mismatch: "That sign-in link expired. Try again.",
  please_restart_the_process: "That sign-in link expired. Try again.",
};

export function signInErrorMessage(code: string) {
  return ERRORS[code] ?? "Buffer didn't let us sign you in. Try again.";
}
