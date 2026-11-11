import { iconButton } from "@surge/ui";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * A modal on the native <dialog>: focus moves in and is trapped, Escape and
 * the close button close it, and focus returns to the opener.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  leading,
  children,
  footer,
  closeOnBackdrop = false,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Before the title, e.g. an avatar. */
  leading?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Close on a click outside the dialog (for views with nothing to lose). */
  closeOnBackdrop?: boolean;
  /** 720px wide instead of 520px, for multi-step forms. */
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the backdrop click mirrors Escape, which onCancel handles.
    <dialog
      aria-labelledby={titleId}
      className={cn(
        "m-auto rounded-dialog bg-paper p-0 text-ink shadow-[0_24px_64px_-12px_rgb(15_23_42/0.35)] backdrop:bg-pitch/40 open:animate-menu-in motion-reduce:open:animate-none",
        wide ? "w-[min(720px,calc(100vw-32px))]" : "w-[min(520px,calc(100vw-32px))]",
      )}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // The backdrop is the <dialog> itself; the content fills it edge to edge.
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
      onClose={onClose}
      ref={ref}
    >
      {open && (
        <div className="flex flex-col gap-5 p-6">
          <div className="flex items-start gap-3">
            {leading}
            <div className="min-w-0 flex-1">
              <h2 className="font-bold font-display text-xl text-pitch" id={titleId}>
                {title}
              </h2>
              {description && <p className="mt-1 text-ink-2 text-sm">{description}</p>}
            </div>
            <button aria-label="Close" className={iconButton} onClick={onClose} type="button">
              <span aria-hidden className="text-lg leading-none">
                ×
              </span>
            </button>
          </div>
          {children}
          {footer && <div className={cn("flex flex-wrap justify-end gap-2")}>{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

/** One choice out of a few, as filled pills (radio group semantics). */
export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  format = String,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  format?: (v: T) => string;
}) {
  return (
    <fieldset>
      <legend className="mb-2 font-semibold text-sm">{label}</legend>
      <div className="inline-flex flex-wrap gap-1 rounded-full bg-fill p-1">
        {options.map((o) => (
          <label
            className="cursor-pointer rounded-full px-3.5 py-1.5 font-semibold text-ink-2 text-sm transition-colors hover:bg-fill-hover has-checked:bg-paper has-checked:text-pitch has-checked:shadow-[0_1px_2px_rgb(15_23_42/0.08)] has-focus-visible:shadow-[0_0_0_2px_var(--color-paper),0_0_0_4px_var(--color-ring)]"
            key={String(o)}
          >
            <input
              checked={o === value}
              className="sr-only"
              name={label}
              onChange={() => onChange(o)}
              type="radio"
            />
            {format(o)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
