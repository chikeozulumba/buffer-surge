import { Login03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { button } from "@surge/ui";
import { useState } from "react";
import { toast } from "@/components/ui/sonner";
import { authClient } from "@/lib/auth-client";
import { Spinner } from "./ui";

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
          <HugeiconsIcon icon={Login03Icon} size={18} strokeWidth={1.8} />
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
