// Choosing the dashboard's theme (lib/theme.ts): System, Light, Dark or
// Pitch black. Two layouts: "compact" icons for the account menu, and
// "cards" with a small preview for Settings. Both are radio groups, so
// arrow keys move between choices and screen readers announce them.
import { ComputerIcon, Moon02Icon, Sun03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cx } from "@surge/ui";
import type { KeyboardEvent, ReactNode } from "react";
import { type ThemeChoice, useTheme } from "@/lib/theme";

const BlackIcon = () => (
  <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden>
    <circle cx="12" cy="12" r="8.25" fill="currentColor" />
  </svg>
);

const OPTIONS: { id: ThemeChoice; label: string; hint: string; icon: ReactNode }[] = [
  {
    id: "system",
    label: "System",
    hint: "Match your device",
    icon: <HugeiconsIcon icon={ComputerIcon} size={16} strokeWidth={1.8} />,
  },
  {
    id: "light",
    label: "Light",
    hint: "Light surfaces",
    icon: <HugeiconsIcon icon={Sun03Icon} size={16} strokeWidth={1.8} />,
  },
  {
    id: "dark",
    label: "Dark",
    hint: "Soft dark greys",
    icon: <HugeiconsIcon icon={Moon02Icon} size={16} strokeWidth={1.8} />,
  },
  { id: "black", label: "Pitch black", hint: "True black, for OLED", icon: <BlackIcon /> },
];

// What each choice looks like, for the Settings cards: canvas, card, text.
const PREVIEW: Record<
  Exclude<ThemeChoice, "system">,
  { canvas: string; card: string; line: string; text: string; accent: string }
> = {
  light: {
    canvas: "#f7fdfb",
    card: "#ffffff",
    line: "#e3e9e7",
    text: "#0f172a",
    accent: "#7c4ddf",
  },
  dark: { canvas: "#0b1120", card: "#111a2b", line: "#1e2636", text: "#e7ebf3", accent: "#a78bfa" },
  black: {
    canvas: "#000000",
    card: "#0a0a0a",
    line: "#1d1d1d",
    text: "#ededed",
    accent: "#a78bfa",
  },
};

function Preview({ id }: { id: ThemeChoice }) {
  // System: half light, half dark.
  const half = (t: keyof typeof PREVIEW, side: "left" | "right") => {
    const p = PREVIEW[t];
    return (
      <div
        className={cx(
          "absolute inset-y-0 overflow-hidden",
          side === "left" ? "left-0 w-1/2" : "right-0 w-1/2",
        )}
        style={{ background: p.canvas }}
      >
        <div
          className="absolute top-3 left-3 h-[calc(100%-12px)] w-[150%] rounded-tl-[8px] border"
          style={{ background: p.card, borderColor: p.line }}
        >
          <div className="mt-2.5 ml-2.5 h-1.5 w-10 rounded-full" style={{ background: p.text }} />
          <div
            className="mt-1.5 ml-2.5 h-1.5 w-16 rounded-full opacity-40"
            style={{ background: p.text }}
          />
          <div className="mt-2.5 ml-2.5 h-3 w-8 rounded-full" style={{ background: p.accent }} />
        </div>
      </div>
    );
  };
  return (
    <div
      className="relative h-[76px] overflow-hidden rounded-[10px] border border-line"
      aria-hidden
    >
      {id === "system" ? (
        <>
          {half("light", "left")}
          {half("dark", "right")}
        </>
      ) : (
        <div className="absolute inset-0" style={{ background: PREVIEW[id].canvas }}>
          <div
            className="absolute top-3 left-3 h-full w-full rounded-tl-[8px] border"
            style={{ background: PREVIEW[id].card, borderColor: PREVIEW[id].line }}
          >
            <div
              className="mt-2.5 ml-2.5 h-1.5 w-12 rounded-full"
              style={{ background: PREVIEW[id].text }}
            />
            <div
              className="mt-1.5 ml-2.5 h-1.5 w-20 rounded-full opacity-40"
              style={{ background: PREVIEW[id].text }}
            />
            <div
              className="mt-2.5 ml-2.5 h-3 w-9 rounded-full"
              style={{ background: PREVIEW[id].accent }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function ThemePicker({ variant }: { variant: "compact" | "cards" }) {
  const { choice, setChoice } = useTheme();

  // Radio group keys: arrows move and select, wrapping round.
  function onKey(e: KeyboardEvent<HTMLButtonElement>) {
    const i = OPTIONS.findIndex((o) => o.id === choice);
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const next = OPTIONS[(i + step + OPTIONS.length) % OPTIONS.length];
    if (!next) return;
    setChoice(next.id);
    (
      e.currentTarget.parentElement?.querySelector(
        `[data-theme-option="${next.id}"]`,
      ) as HTMLElement | null
    )?.focus();
  }

  if (variant === "compact") {
    return (
      <div
        role="radiogroup"
        aria-label="Theme"
        className="grid grid-cols-4 gap-1 rounded-[10px] bg-canvas p-1"
      >
        {OPTIONS.map((o) => {
          const selected = o.id === choice;
          return (
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radio group of buttons (roving tabindex)
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={o.label}
              title={o.label}
              data-theme-option={o.id}
              tabIndex={selected ? 0 : -1}
              onKeyDown={onKey}
              onClick={() => setChoice(o.id)}
              className={cx(
                "grid h-8 place-items-center rounded-[7px] text-ink-2 transition-colors focus-visible:shadow-[0_0_0_2px_var(--color-ring)] focus-visible:outline-none",
                selected
                  ? "bg-paper text-ink shadow-[0_0_0_1px_var(--color-line-strong)]"
                  : "hover:text-ink",
              )}
            >
              {o.icon}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="grid grid-cols-4 gap-3 max-[720px]:grid-cols-2"
    >
      {OPTIONS.map((o) => {
        const selected = o.id === choice;
        return (
          // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radio group of buttons (roving tabindex)
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-theme-option={o.id}
            tabIndex={selected ? 0 : -1}
            onKeyDown={onKey}
            onClick={() => setChoice(o.id)}
            className={cx(
              "flex flex-col gap-2.5 rounded-tile border bg-paper p-2.5 text-left transition-colors focus-visible:shadow-[0_0_0_2px_var(--color-paper),0_0_0_4px_var(--color-ring)] focus-visible:outline-none",
              selected
                ? "border-primary shadow-[0_0_0_1px_var(--color-primary)]"
                : "border-line hover:border-line-strong",
            )}
          >
            <Preview id={o.id} />
            <span className="flex items-center gap-2 px-0.5">
              <span className={cx("text-ink-2", selected && "text-primary")}>{o.icon}</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-ink">{o.label}</span>
                <span className="block truncate text-xs text-ink-3">{o.hint}</span>
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
