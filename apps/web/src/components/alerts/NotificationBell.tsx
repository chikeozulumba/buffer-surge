import { Notification03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { NotificationView } from "@surge/shared/alerts";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const POLL_MS = 60_000;

/**
 * Alert notifications in the top bar: an unread count, and the latest in a
 * menu. Opening it marks them read. Checks for new ones every minute.
 */
export function NotificationBell() {
  const [items, setItems] = useState<NotificationView[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();

  const load = useCallback(() => {
    void api
      .notifications()
      .then((r) => {
        setItems(r.notifications);
        setUnread(r.unread);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: close on navigation
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && unread) {
      setUnread(0);
      void api.readNotifications().catch(() => {});
    }
  }

  return (
    <div className="relative flex-none" ref={ref}>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        className="relative grid size-9 place-items-center rounded-full text-ink-2 hover:bg-canvas-strong aria-expanded:bg-canvas-strong"
        onClick={toggle}
        type="button"
      >
        <HugeiconsIcon icon={Notification03Icon} size={20} strokeWidth={1.8} />
        {unread > 0 && (
          <span
            aria-hidden
            className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 font-bold text-[10px] text-on-primary"
          >
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          className="absolute top-[calc(100%+8px)] right-0 z-60 w-[min(360px,calc(100vw-32px))] animate-menu-in rounded-[14px] bg-paper p-1.5 shadow-[0_12px_32px_-8px_rgb(15_23_42/0.25),0_2px_6px_rgb(15_23_42/0.08)]"
          role="menu"
        >
          <p className="px-3 pt-2 pb-1 font-semibold text-sm">Notifications</p>
          {items.length ? (
            <ul className="max-h-[420px] overflow-y-auto">
              {items.map((n) => (
                <li key={n.id}>
                  <button
                    className={cn(
                      "block w-full rounded-[10px] px-3 py-2.5 text-left hover:bg-fill",
                      !n.readAt && "bg-highlight/50",
                    )}
                    onClick={() => void navigate({ href: n.link ?? "/posts" })}
                    role="menuitem"
                    type="button"
                  >
                    <span className="block font-semibold text-pitch text-sm">{n.title}</span>
                    <span className="line-clamp-2 block text-ink-2 text-xs">{n.body}</span>
                    <span className="mt-0.5 block text-ink-3 text-xs">
                      {relativeTime(n.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 pb-3 text-ink-3 text-sm">
              Nothing yet. Alerts you set on scheduled posts notify you here.
            </p>
          )}
          <Link
            className="block rounded-[10px] px-3 py-2 font-semibold text-primary text-sm no-underline hover:bg-fill hover:no-underline"
            role="menuitem"
            to="/alerts"
          >
            All alerts
          </Link>
        </div>
      )}
    </div>
  );
}
