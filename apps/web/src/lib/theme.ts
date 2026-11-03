// The dashboard's colour theme: light, dark, pitch black, or the device's
// setting ("system", the default). The choice is kept in this browser
// (localStorage) and applied as <html data-theme="light|dark|black">;
// the colours live in @pulse/ui's theme.css. index.html applies the
// saved theme before first paint, so a dark page never flashes white.
import { useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark" | "black";
export type Theme = "light" | "dark" | "black";

const KEY = "pulse.theme";
const CHOICES: ThemeChoice[] = ["system", "light", "dark", "black"];
// The browser bar colour for each theme (<meta name="theme-color">).
const BAR: Record<Theme, string> = { light: "#f7fdfb", dark: "#0b1120", black: "#000000" };

const media =
  typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const listeners = new Set<() => void>();

function readChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    return CHOICES.includes(saved as ThemeChoice) ? (saved as ThemeChoice) : "system";
  } catch {
    return "system";
  }
}

const resolve = (choice: ThemeChoice): Theme =>
  choice === "system" ? (media?.matches ? "dark" : "light") : choice;

function apply() {
  const theme = resolve(readChoice());
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme === "light" ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BAR[theme]);
  for (const l of listeners) l();
}

export function setThemeChoice(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Storage blocked: the choice still applies until the page reloads.
  }
  current = choice;
  apply();
}

let current: ThemeChoice = typeof window !== "undefined" ? readChoice() : "system";

// Follow the device when the choice is "system", and other tabs' choices.
if (typeof window !== "undefined") {
  media?.addEventListener("change", () => current === "system" && apply());
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    current = readChoice();
    apply();
  });
  apply();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

// The saved choice and the theme in effect, kept in sync with changes.
export function useTheme() {
  const choice = useSyncExternalStore(
    subscribe,
    () => current,
    () => "system" as ThemeChoice,
  );
  const theme = useSyncExternalStore(
    subscribe,
    () => resolve(current),
    () => "light" as Theme,
  );
  return { choice, theme, setChoice: setThemeChoice };
}
