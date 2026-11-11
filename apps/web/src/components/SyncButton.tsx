import { RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { button } from "@surge/ui";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { toast } from "./ui/sonner";

const POLL_MS = 3000;
const GIVE_UP_MS = 2 * 60 * 1000;

/**
 * "Sync now": asks the worker to read Buffer straight away, waits for the
 * sync to finish (sync status changes), then reloads the list.
 */
export function SyncButton({ lastSucceededAt }: { lastSucceededAt: string | null }) {
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  async function sync() {
    setSyncing(true);
    const started = Date.now();
    try {
      await api.syncNow();
    } catch (err) {
      setSyncing(false);
      if (err instanceof ApiError && err.status === 409) {
        toast.error("Reconnect Buffer to sync", {
          description: "Buffer stopped accepting Forecast's access. Sign in with Buffer again.",
        });
      } else if (err instanceof ApiError && err.status === 429) {
        toast("No more manual syncs today", {
          description: "Forecast still syncs your Buffer posts on its own through the day.",
        });
      } else {
        toast.error("Couldn't start a sync", { description: "Try again in a moment." });
      }
      return;
    }
    const check = async () => {
      try {
        const s = await api.syncStatus();
        if (s.status === "error") {
          setSyncing(false);
          toast.error("Sync didn't finish", { description: "Forecast retries automatically." });
          return;
        }
        if (s.lastSucceededAt && s.lastSucceededAt !== lastSucceededAt) {
          setSyncing(false);
          await router.invalidate();
          toast.success("Posts synced from Buffer");
          return;
        }
      } catch {}
      if (Date.now() - started > GIVE_UP_MS) {
        setSyncing(false);
        toast("Still syncing", { description: "New posts will appear when it finishes." });
        return;
      }
      timer.current = setTimeout(check, POLL_MS);
    };
    timer.current = setTimeout(check, POLL_MS);
  }

  return (
    <button
      aria-live="polite"
      className={cn(button({ variant: "secondary", size: "sm" }), "gap-1.5")}
      disabled={syncing}
      onClick={sync}
      type="button"
    >
      <HugeiconsIcon
        aria-hidden
        className={cn(syncing && "animate-spin motion-reduce:animate-none")}
        color="currentColor"
        icon={RefreshIcon}
        size={15}
        strokeWidth={1.8}
      />
      {syncing ? "Syncing…" : "Sync now"}
    </button>
  );
}
