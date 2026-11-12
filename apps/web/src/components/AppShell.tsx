import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, type LinkProps, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { SessionData } from "@/lib/auth-client";
import { PRIVACY_URL, TERMS_URL } from "@/lib/site";
import { useOnline } from "@/lib/use-online";
import { cn } from "@/lib/utils";
import { NotificationBell } from "./alerts/NotificationBell";
import { BufferKeyNotice } from "./BufferKeyNotice";
import { IconExports, IconPosts, IconSettings, IconSignOut, IconTour, IconTrends } from "./icons";
import { ThemePicker } from "./ThemePicker";
import { replayTours } from "./Tour";
import { Wordmark } from "./ui";

type NavItem = { to: LinkProps["to"]; label: string; icon: ReactNode };

const NAV: NavItem[] = [
  { to: "/posts", label: "Posts", icon: <IconPosts /> },
  { to: "/trends", label: "Trends", icon: <IconTrends /> },
  { to: "/exports", label: "Exports", icon: <IconExports /> },
];

// A top-bar link: a pill, tinted with the brand highlight when active.
const NAV_LINK =
  "flex h-9 items-center whitespace-nowrap rounded-full px-3.5 text-base text-ink-2 no-underline transition-colors hover:bg-fill hover:text-ink hover:no-underline data-[status=active]:bg-highlight data-[status=active]:font-semibold data-[status=active]:text-pitch";

const MENU_ITEM =
  "flex h-9 w-full items-center gap-2.5 rounded-[9px] bg-transparent px-2.5 text-base text-ink no-underline hover:bg-fill hover:no-underline [&_svg]:text-ink-2";

// A phone tab: icon over a label, 11px so five fit.
const TAB =
  "flex min-w-0 flex-col items-center gap-[3px] rounded-[10px] py-1.5 text-[11px] text-ink-3 no-underline hover:text-ink hover:no-underline data-[status=active]:font-semibold data-[status=active]:text-pitch data-[status=active]:[&_svg]:text-primary";

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function Avatar({ name, size = 32 }: { name: string; size?: 30 | 32 }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid flex-none place-items-center rounded-full bg-highlight font-bold text-primary text-xs",
        size === 30 ? "size-[30px]" : "size-8",
      )}
    >
      {initials(name)}
    </span>
  );
}

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

// Account menu, dropped below the avatar button in the top bar.
function AccountMenu({
  user,
  onSignOut,
  onNavigate,
}: {
  user: SessionData["user"];
  onSignOut: () => void;
  onNavigate: () => void;
}) {
  return (
    <div
      className="absolute top-[calc(100%+8px)] right-0 z-60 min-w-[232px] animate-menu-in rounded-[14px] bg-paper p-1.5 shadow-[0_12px_32px_-8px_rgb(15_23_42/0.25),0_2px_6px_rgb(15_23_42/0.08)]"
      role="menu"
    >
      <div className="mb-1 border-line border-b px-2.5 pt-2 pb-2.5">
        <div className="font-bold text-sm">{user.name}</div>
        <div className="overflow-hidden text-ellipsis text-ink-3 text-xs">{user.email}</div>
      </div>
      <div className="my-1 border-line border-b px-1 pt-1 pb-2" role="none">
        <div className="mb-1.5 px-1.5 font-semibold text-ink-3 text-xs">Theme</div>
        <ThemePicker variant="compact" />
      </div>
      <Link className={MENU_ITEM} onClick={onNavigate} role="menuitem" to="/settings">
        <IconSettings /> Settings
      </Link>
      <button
        className={MENU_ITEM}
        onClick={() => {
          onNavigate();
          void replayTours();
        }}
        role="menuitem"
        type="button"
      >
        <IconTour /> Take the tour
      </button>
      <button className={MENU_ITEM} onClick={onSignOut} role="menuitem" type="button">
        <IconSignOut /> Sign out
      </button>
      <div className="mt-1 flex gap-3 border-line border-t px-3 pt-2.5 pb-1 text-ink-3 text-xs">
        <a className="hover:text-pitch" href={PRIVACY_URL} role="menuitem">
          Privacy
        </a>
        <a className="hover:text-pitch" href={TERMS_URL} role="menuitem">
          Terms
        </a>
      </div>
    </div>
  );
}

// App shell, in MeetPay's flat style: a sticky white top bar (wordmark,
// text page links, account menu) with a hairline over the canvas.
// Phones keep a bottom tab bar, since five links don't fit across the top.
export function AppShell({
  user,
  onSignOut,
  children,
}: {
  user: SessionData["user"];
  onSignOut: () => void;
  children: ReactNode;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const online = useOnline();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  const menuRef = useDismiss(menuOpen, closeMenu);

  // biome-ignore lint/correctness/useExhaustiveDependencies: close the menu on navigation
  useEffect(() => setMenuOpen(false), [pathname]);

  return (
    <div className="flex min-h-screen flex-col">
      {/* ── Top bar ──────────────────────────────────────────────────── */}
      <header className="sticky top-0 z-50 border-line border-b bg-paper">
        <div className="mx-auto flex h-16 w-full max-w-[1240px] items-center gap-6 px-[clamp(16px,3.5vw,44px)] max-[860px]:h-14 max-[860px]:px-4">
          <Link aria-label="forecast home" className="no-underline hover:no-underline" to="/posts">
            <Wordmark />
          </Link>
          <nav
            aria-label="Main"
            className="flex min-w-0 items-center gap-1 overflow-x-auto max-[860px]:hidden"
            data-tour="nav"
          >
            {NAV.map((item) => (
              <Link className={NAV_LINK} key={String(item.to)} to={item.to}>
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto">
            <NotificationBell />
          </div>
          <div className="-ml-4 relative flex-none" data-tour="account" ref={menuRef}>
            <button
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label="Account"
              className="flex items-center gap-2 rounded-full p-1 pr-2.5 text-ink hover:bg-canvas-strong aria-expanded:bg-canvas-strong max-[860px]:pr-1"
              onClick={() => setMenuOpen((o) => !o)}
              type="button"
            >
              <Avatar name={user.name} size={30} />
              <span className="max-w-[160px] truncate font-semibold text-sm max-[860px]:hidden">
                {user.name}
              </span>
              <span className="grid text-ink-3 max-[860px]:hidden">
                <HugeiconsIcon icon={ArrowDown01Icon} size={16} strokeWidth={1.8} />
              </span>
            </button>
            {menuOpen && <AccountMenu onNavigate={closeMenu} onSignOut={onSignOut} user={user} />}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full min-w-0 max-w-[1240px] px-[clamp(16px,3.5vw,44px)] pt-6 pb-16 max-[860px]:px-4 max-[860px]:pt-5 max-[860px]:pb-[calc(88px+env(safe-area-inset-bottom))]">
        {!online && (
          <p
            className="mb-4 flex items-center gap-3 rounded-tile bg-butter/20 px-4 py-2.5 text-sm text-warn"
            role="status"
          >
            <img
              alt=""
              className="h-8 w-auto in-data-[theme=black]:invert in-data-[theme=dark]:invert"
              height={32}
              src="/illustrations/phone-hotspot.svg"
            />
            You're offline. Forecast shows what it last loaded and catches up when you reconnect.
          </p>
        )}
        <BufferKeyNotice />
        {children}
      </main>

      {/* ── Tab bar (phones) ─────────────────────────────────────────── */}
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 hidden auto-cols-fr grid-flow-col border-line border-t bg-paper px-2 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] max-[860px]:grid"
      >
        {NAV.map((item) => (
          <Link className={TAB} key={String(item.to)} to={item.to}>
            {item.icon}
            <span className="max-w-full truncate">{item.label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
