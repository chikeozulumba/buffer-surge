import type { ReactNode } from "react";
import { ZodError } from "zod";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Line illustrations (public/illustrations), one per kind of state. */
const ART = {
  "no-posts": "social-media",
  syncing: "uploading",
  forecasting: "machine-learning",
  "no-forecast": "analyze-data",
  "no-trends": "hot-trending",
  "trends-failed": "business-graph-collapsing",
  "not-found": "empty-state-no-user-found",
  reconnect: "security-shield",
  offline: "phone-hotspot",
  error: "bug",
} as const;
export type Art = keyof typeof ART;

/**
 * An empty, loading or error state: an illustration, what's going on, and what
 * to do next. The illustrations are black line art, inverted on dark themes.
 */
export function StateView({
  art,
  title,
  children,
  actions,
  size = "md",
  alert = false,
  className,
}: {
  art: Art;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  size?: "sm" | "md";
  /** Announce it (errors); empty and loading states stay quiet. */
  alert?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mx-auto flex max-w-[52ch] flex-col items-center text-center",
        size === "sm" ? "gap-2 px-4 py-6" : "gap-3 px-6 py-12",
        className,
      )}
      role={alert ? "alert" : "status"}
    >
      <img
        alt=""
        className={cn(
          "pointer-events-none select-none in-data-[theme=black]:invert in-data-[theme=dark]:invert in-data-[theme=black]:opacity-85 in-data-[theme=dark]:opacity-85",
          size === "sm" ? "h-24 w-auto" : "h-40 w-auto max-[640px]:h-32",
        )}
        height={size === "sm" ? 96 : 160}
        src={`/illustrations/${ART[art]}.svg`}
      />
      <h2
        className={cn("font-bold font-display text-pitch", size === "sm" ? "text-base" : "text-lg")}
      >
        {title}
      </h2>
      {children && <div className="text-ink-2 text-sm leading-relaxed">{children}</div>}
      {actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

export type ErrorState = {
  art: Art;
  title: string;
  body: string;
  /** Trying again could help (network, server). */
  retry: boolean;
  /** A reload is the fix (the page is older than the API). */
  reload: boolean;
};

/** What to tell someone about a failed load, by what actually went wrong. */
export function errorState(error: unknown, online = true): ErrorState {
  if (error instanceof ApiError && error.status === 404) {
    return {
      art: "not-found",
      title: "Not found",
      body: "It may have been deleted in Buffer, or it belongs to another account.",
      retry: false,
      reload: false,
    };
  }
  if (!online || error instanceof TypeError) {
    // fetch() rejects with a TypeError when the network or the server can't be reached.
    return {
      art: "offline",
      title: online ? "Can't reach Forecast" : "You're offline",
      body: online
        ? "The connection to Forecast dropped. Check your internet and try again."
        : "Reconnect to the internet, then try again.",
      retry: true,
      reload: false,
    };
  }
  if (error instanceof ZodError) {
    return {
      art: "error",
      title: "Forecast sent something this page can't read",
      body: "Reload to get the latest version. If it keeps happening, it's a bug on our side.",
      retry: false,
      reload: true,
    };
  }
  if (error instanceof ApiError && error.status >= 500) {
    return {
      art: "error",
      title: "Forecast hit a problem",
      body: "It's on our side, not something you did. Try again in a moment.",
      retry: true,
      reload: false,
    };
  }
  return {
    art: "error",
    title: "Something went wrong",
    body: "Try again. If it keeps happening, reload the page.",
    retry: true,
    reload: true,
  };
}
