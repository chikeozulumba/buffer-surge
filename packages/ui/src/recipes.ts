// Class recipes for Surge's shared primitives (ported from MeetPay's design
// system), written as Tailwind utilities on the tokens in theme.css. Use them
// through className, wrapped in cn() when overriding one. Every class here is
// a complete literal so Tailwind's scanner finds it.
//
// Control heights are one scale:
//   xs 28px  dense inline actions (buttons only)
//   sm 32px  compact controls (header, table rows, pager, icon buttons)
//   md 40px  default buttons (primary included) and form fields
//   lg 50px  prominent standalone actions
//   xl 56px  hero / landing actions (buttons only)
// Controls in one row share a size, so a dialog's Cancel lines up with its
// Save.

export type ClassValue = string | false | null | undefined;
export const cx = (...classes: ClassValue[]) => classes.filter(Boolean).join(" ");

export type ControlSize = "sm" | "md" | "lg";

// ── Buttons ──────────────────────────────────────────────────────────
//
// State is shown by fill, never by a border: hover deepens the fill, keyboard
// focus adds a halo (a 2px paper gap, then the ring colour).
//
// Variants
//   primary      brand fill: the one main action on a screen or dialog
//   secondary    soft neutral fill: everyday actions (default)
//   outline      soft brand-tint fill and brand text: a positive action that
//                shouldn't compete with the primary one
//   ghost        no fill until hover: low-emphasis actions, toolbars, close
//   danger       soft red-tint fill, red text: reversible destructive actions
//   destructive  red fill: irreversible ones, usually inside a confirm step
//   link         text only, brand colour: inline actions in sentences
// Sizes (heights): xs 28, sm 32, md 40, lg 50, xl 56; every variant defaults
// to md. `icon` makes a square button for a lone icon; give it an aria-label.

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger"
  | "destructive"
  | "link";
export type ButtonSize = "xs" | ControlSize | "xl";

const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center gap-[7px] whitespace-nowrap border border-transparent font-semibold leading-[1.3] no-underline transition-[background-color,color,box-shadow] duration-150 hover:no-underline focus-visible:shadow-[0_0_0_2px_var(--color-paper),0_0_0_4px_var(--color-ring)] disabled:cursor-default disabled:opacity-50 [&_svg]:shrink-0";

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  // Brand button spec: bold, 1px brand border, darker border + fill on
  // hover, 2px ring with 2px offset on keyboard focus.
  primary:
    "bg-primary font-bold text-on-primary hover:not-disabled:bg-primary-hover disabled:pointer-events-none",
  secondary: "bg-fill text-ink hover:not-disabled:bg-fill-hover",
  outline: "bg-highlight text-primary-hover hover:not-disabled:bg-highlight-line",
  ghost: "bg-transparent text-ink-2 hover:not-disabled:bg-fill hover:not-disabled:text-ink",
  danger: "bg-danger/8 text-danger hover:not-disabled:bg-danger/15",
  destructive:
    "bg-danger font-bold text-on-danger hover:not-disabled:bg-danger-hover focus-visible:shadow-[0_0_0_2px_var(--color-paper),0_0_0_4px_var(--color-danger)]",
  link: "bg-transparent text-primary hover:not-disabled:underline hover:not-disabled:underline-offset-[3px]",
};

// Height, padding and type size per size. Every button is a pill, so padding is a little wider than the height needs.
const BUTTON_SIZE: Record<ButtonSize, string> = {
  xs: "h-7 rounded-full px-2.5 text-xs",
  sm: "h-8 rounded-full px-3 text-sm",
  md: "h-10 rounded-full px-4 text-base",
  lg: "h-[50px] rounded-full px-5 text-base",
  xl: "h-14 rounded-full px-7 text-md",
};

const BUTTON_ICON_SIZE: Record<ButtonSize, string> = {
  xs: "size-7 rounded-full",
  sm: "size-8 rounded-full",
  md: "size-10 rounded-full",
  lg: "size-[50px] rounded-full",
  xl: "size-14 rounded-full",
};

// Text size for the link variant, which has no box.
const LINK_TEXT: Record<ButtonSize, string> = {
  xs: "text-xs",
  sm: "text-sm",
  md: "text-base",
  lg: "text-md",
  xl: "text-md",
};

export function button({
  variant = "secondary",
  size,
  icon = false,
  block = false,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: boolean;
  block?: boolean;
} = {}) {
  const s = size ?? "md";
  let sizing: string;
  if (variant === "link") sizing = cx("h-auto rounded-sm p-0", LINK_TEXT[s]);
  else if (icon) sizing = cx(BUTTON_ICON_SIZE[s], "p-0");
  // Filled buttons at lg read better at 16px.
  else if ((variant === "primary" || variant === "destructive") && s === "lg")
    sizing = "h-[50px] min-w-[50px] rounded-full px-5 text-md";
  else sizing = BUTTON_SIZE[s];
  return cx(BUTTON_BASE, BUTTON_VARIANT[variant], sizing, block && "w-full");
}

// Square, borderless icon button (sidebar toggle, avatar, close).
export const iconButton =
  "grid size-8 min-w-8 place-items-center rounded-full border-0 bg-transparent p-0 text-ink-2 hover:bg-canvas hover:text-ink";

// ── Form fields ──────────────────────────────────────────────────────

export const field = "flex flex-col gap-1.5 text-sm font-semibold text-ink";
export const fieldHint = "text-xs font-normal text-ink-3";

// Inputs sit inside bold labels, so typed text and placeholders reset to
// regular weight and read as content. Fields are filled wells: hover deepens
// the fill; focus lifts the field to paper with the focus halo. No border
// changes. aria-invalid swaps the halo for a red one.
const INPUT_BASE =
  "w-full border border-transparent bg-fill px-3 text-base font-normal text-ink outline-none transition-[background-color,box-shadow] duration-150 placeholder:font-normal placeholder:text-ink-3 hover:bg-fill-hover focus:bg-paper focus:shadow-focus aria-invalid:bg-danger/6 aria-invalid:focus:shadow-[0_0_0_3px_rgb(180_35_24/0.22)] disabled:opacity-60 disabled:hover:bg-fill";

export function input({
  size = "md",
  multiline = false,
}: {
  size?: ControlSize;
  multiline?: boolean;
} = {}) {
  if (multiline) return cx(INPUT_BASE, "min-h-9 rounded-control py-2");
  return cx(
    INPUT_BASE,
    size === "lg"
      ? "h-[50px] rounded-control-lg"
      : size === "sm"
        ? "h-8 rounded-control-sm text-sm"
        : "h-10 rounded-control",
  );
}

// ── Surfaces ─────────────────────────────────────────────────────────

export function card({ flush = false }: { flush?: boolean } = {}) {
  return cx("rounded-card border border-line bg-paper", flush ? "overflow-hidden" : "px-6 py-5");
}
export const cardTitle = "font-display text-md font-bold";

// One card split into sections by hairlines. The grid's 1px gaps show the line colour
// through, so dividers line up whatever the layout; each section is a panelCell.
export const panel = "grid gap-px overflow-hidden rounded-card border border-line bg-line";
export const panelCell = "min-w-0 bg-paper px-6 py-5 max-[640px]:px-4";
export const cardHead = "flex items-center gap-3 border-b border-line px-6 py-4";

// ── Status ───────────────────────────────────────────────────────────

export type Tone = "neutral" | "brand" | "success" | "warn" | "danger";

// Soft tint of the tone with its text colour: the one status style. Readable without the colour too:
// every pill carries its label.
const TONE_FILL: Record<Tone, string> = {
  neutral: "bg-neutral/10 text-neutral",
  success: "bg-success/10 text-success",
  warn: "bg-warn-line/45 text-warn",
  danger: "bg-danger/10 text-danger",
  brand: "bg-highlight text-primary-hover",
};

// A small status pill. The dot carries the tone; `dot: false` drops it,
// `live` pulses it, `compact` is 18px tall.
export function badge(
  tone: Tone = "neutral",
  {
    dot = true,
    live = false,
    compact = false,
  }: { dot?: boolean; live?: boolean; compact?: boolean } = {},
) {
  return cx(
    "inline-flex items-center gap-[5px] whitespace-nowrap rounded-full px-2.5 text-xs font-semibold",
    compact ? "leading-[18px]" : "leading-[22px]",
    TONE_FILL[tone],
    dot && "before:size-1.5 before:rounded-full before:bg-current before:content-['']",
    live && "before:animate-pulse-dot",
  );
}

// The same pill a touch roomier, for lists where status is the point.
export function pill(
  tone: Tone = "neutral",
  { dot = true, live = false }: { dot?: boolean; live?: boolean } = {},
) {
  return cx(
    "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-[3px] text-xs leading-4 font-semibold",
    TONE_FILL[tone],
    dot && "before:size-1.5 before:rounded-full before:bg-current before:content-['']",
    live && "before:animate-pulse-dot",
  );
}

export type AlertTone = "neutral" | "error" | "warn" | "brand";

// Tone is an even 1px border, text colour and a soft tint of the same hue
// (warn uses the butter accent) — no accent stripe — so a notice reads as
// part of the page rather than shouting from its edge.
const ALERT_TONE: Record<AlertTone, string> = {
  neutral: "border-line-strong bg-paper text-ink-2",
  error: "border-danger-line bg-danger/5 text-danger",
  warn: "border-butter-deep/50 bg-butter/20 text-warn",
  brand: "border-highlight-line bg-highlight/60 text-primary-hover",
};

export function alert(
  tone: AlertTone = "neutral",
  { compact = false }: { compact?: boolean } = {},
) {
  return cx(
    "rounded-tile border",
    compact ? "px-3.5 py-2.5 text-sm" : "px-4 py-3 text-base",
    ALERT_TONE[tone],
  );
}

// Page titles: display type, heavy and tight.
export const pageTitle =
  "font-display text-[30px] leading-[1.1] font-bold tracking-[-0.02em] text-pitch max-[640px]:text-[26px]";

export const spinner =
  "inline-block size-4 animate-spin rounded-full border-2 border-line border-t-primary";

// Placeholder block for content that's loading: give it a size (h-*, w-*)
// and a radius (rounded-md for text, rounded-full for avatars). The pulse
// stops under reduced motion (theme.css base layer).
export const skeleton = "block animate-pulse bg-line/80";

// ── Segmented tabs / filters ─────────────────────────────────────────
// Pills on a soft track; the active one fills. No underline borders.

export const tabs = "inline-flex gap-1 rounded-full bg-fill p-1";
// Selected via aria-selected (buttons) or data-status="active" (router links).
export const tab =
  "flex h-8 items-center rounded-full px-3.5 text-sm font-semibold text-ink-2 no-underline transition-colors hover:bg-fill-hover hover:text-ink hover:no-underline aria-selected:bg-paper aria-selected:text-pitch aria-selected:shadow-[0_1px_2px_rgb(15_23_42/0.08)] data-[status=active]:bg-paper data-[status=active]:text-pitch data-[status=active]:shadow-[0_1px_2px_rgb(15_23_42/0.08)]";

// ── Tables ───────────────────────────────────────────────────────────

export const tableScroll = "overflow-x-auto";
export const table =
  "w-full border-collapse [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-paper [&_th]:px-3.5 [&_th]:py-2.5 [&_th]:text-left [&_th]:text-xs [&_th]:font-semibold [&_th]:text-ink-3 [&_td]:border-b [&_td]:border-line [&_td]:px-3.5 [&_td]:py-3 [&_td]:align-middle [&_tr:last-child_td]:border-b-0 [&_th:first-child]:pl-6 [&_td:first-child]:pl-6 [&_th:last-child]:pr-6 [&_td:last-child]:pr-6";
// Right-aligned figures (important: beats the table's th text-left).
export const num = "text-right! whitespace-nowrap";
