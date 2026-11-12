import type { BufferKeyStatus } from "@surge/shared/buffer-key";
import { alert, button } from "@surge/ui";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { getPreferences, setCachedPreferences } from "@/lib/preferences";
import { cn } from "@/lib/utils";

/**
 * Asks for the user's Buffer API key, which Forecast needs to read how posts
 * actually did. Dismissible; it comes back only if Buffer later turns a saved
 * key down. Not shown on the page where the key is entered.
 */
export function BufferKeyNotice() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [key, setKey] = useState<BufferKeyStatus | null>(null);
  const [dismissed, setDismissed] = useState(true);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read on navigation, so a key saved in Settings hides it
  useEffect(() => {
    let live = true;
    void Promise.all([api.bufferKey(), getPreferences()])
      .then(([k, prefs]) => {
        if (!live) return;
        setKey(k);
        setDismissed(prefs.dismissedNotices.includes("buffer-api-key"));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [pathname]);

  if (!key || pathname.startsWith("/settings/integrations")) return null;
  const rejected = key.connected && !!key.error;
  if (key.connected && !rejected) return null;
  if (dismissed && !rejected) return null;

  async function dismiss() {
    setDismissed(true);
    try {
      setCachedPreferences(await api.dismissNotice("buffer-api-key"));
    } catch {
      // Hidden for this visit anyway; it can show again next time.
    }
  }

  return (
    <aside
      aria-label="Buffer API key"
      className={cn(
        alert(rejected ? "warn" : "brand"),
        "mb-5 flex flex-wrap items-center gap-x-4 gap-y-3",
      )}
    >
      <div className="min-w-[240px] flex-1">
        <p className="font-semibold text-pitch">
          {rejected ? "Buffer stopped accepting your API key" : "See how your posts actually did"}
        </p>
        <p className="mt-0.5 text-ink-2 text-sm">
          {rejected
            ? "Add a new key so Forecast can keep reading your post results."
            : "Buffer only shares post results with your own API key. Add it to compare forecasts with real results, track accuracy and rate your channels."}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Link
          className={button({ variant: "primary", size: "sm" })}
          hash="api-key"
          to="/settings/integrations"
        >
          {rejected ? "Replace the key" : "Add your API key"}
        </Link>
        {!rejected && (
          <button
            className={button({ variant: "ghost", size: "sm" })}
            onClick={() => void dismiss()}
            type="button"
          >
            Not now
          </button>
        )}
      </div>
    </aside>
  );
}
