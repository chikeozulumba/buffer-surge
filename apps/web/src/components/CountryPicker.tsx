import { COUNTRIES, type CountryCode, countryName } from "@surge/shared/countries";
import { MAX_TARGET_COUNTRIES, MIN_TARGET_COUNTRIES } from "@surge/shared/preferences";
import { input } from "@surge/ui";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** A country's flag emoji from its ISO code (regional indicator letters). */
export function flag(code: string): string {
  return String.fromCodePoint(
    ...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65),
  );
}

/** Countries matching the query: names starting with it first, then names containing it, or the exact code. */
export function filterCountries(query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return [...COUNTRIES];
  const starts = COUNTRIES.filter(
    (c) => c.name.toLowerCase().startsWith(q) || c.code.toLowerCase() === q,
  );
  const contains = COUNTRIES.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(q));
  return [...starts, ...contains];
}

/** The visitor's country from the browser locale, if it has one. */
export function localeCountry(): CountryCode | null {
  for (const tag of navigator.languages ?? [navigator.language]) {
    try {
      const region = new Intl.Locale(tag).maximize().region;
      const match = COUNTRIES.find((c) => c.code === region);
      if (match) return match.code;
    } catch {}
  }
  return null;
}

/**
 * Pick 1–5 target countries: a searchable multi-select combobox with flags.
 * Chosen countries show as removable chips; at the maximum, the rest lock.
 */
export function CountryPicker({
  value,
  onChange,
  legend = "Target countries",
}: {
  value: CountryCode[];
  onChange: (next: CountryCode[]) => void;
  legend?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const options = filterCountries(query);
  const full = value.length >= MAX_TARGET_COUNTRIES;
  const name = countryName;

  function toggle(code: CountryCode) {
    if (value.includes(code)) onChange(value.filter((c) => c !== code));
    else if (!full) onChange([...value, code]);
    setQuery("");
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (options.length ? (i + step + options.length) % options.length : 0));
    } else if (e.key === "Enter") {
      const option = options[active];
      if (open && option) {
        e.preventDefault();
        toggle(option.code);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
    } else if (e.key === "Backspace" && !query && value.length) {
      onChange(value.slice(0, -1));
    }
  }

  const activeOption = open ? options[active] : undefined;

  return (
    <div>
      <label className="mb-1 block font-semibold text-ink text-sm" htmlFor={id}>
        {legend}
      </label>
      <p aria-live="polite" className="mb-2 text-ink-3 text-sm" id={`${id}-status`}>
        {value.length} of {MAX_TARGET_COUNTRIES} chosen
        {value.length < MIN_TARGET_COUNTRIES && ": pick at least one"}
        {full && ": that's the most"}
      </p>

      {value.length > 0 && (
        <ul aria-label="Chosen countries" className="mb-2 flex flex-wrap gap-1.5">
          {value.map((code) => (
            <li
              className="inline-flex items-center gap-1.5 rounded-full border border-highlight-line bg-highlight py-1 pr-1 pl-2.5 text-ink text-sm"
              key={code}
            >
              <span aria-hidden>{flag(code)}</span>
              {name(code)}
              <button
                aria-label={`Remove ${name(code)}`}
                className="grid size-5 place-items-center rounded-full text-ink-2 hover:bg-paper hover:text-ink"
                // Removing a chip doesn't open the list (it would cover what's below).
                onClick={() => onChange(value.filter((c) => c !== code))}
                type="button"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="relative">
        <input
          aria-activedescendant={activeOption ? `${id}-${activeOption.code}` : undefined}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-describedby={`${id}-status`}
          aria-expanded={open}
          autoComplete="off"
          className={input()}
          id={id}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Search countries"
          ref={inputRef}
          role="combobox"
          type="text"
          value={query}
        />
        {open && (
          <div
            aria-label="Countries"
            aria-multiselectable="true"
            className="absolute inset-x-0 top-[calc(100%+4px)] z-20 max-h-64 overflow-y-auto rounded-control border border-line-strong bg-paper py-1 shadow-lg"
            id={listId}
            role="listbox"
          >
            {options.length === 0 && (
              <p className="px-3 py-2 text-ink-3 text-sm">No country matches “{query.trim()}”.</p>
            )}
            {options.map((c, i) => {
              const selected = value.includes(c.code);
              const disabled = full && !selected;
              return (
                // Keyboard handling lives on the input (combobox pattern); the mouse picks here.
                // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled by the combobox input
                <div
                  aria-disabled={disabled || undefined}
                  aria-selected={selected}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm",
                    i === active && "bg-canvas-strong",
                    selected && "font-semibold",
                    disabled && "cursor-not-allowed opacity-50",
                  )}
                  id={`${id}-${c.code}`}
                  key={c.code}
                  onClick={() => toggle(c.code)}
                  // Keep focus in the input so the list stays open while picking.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  role="option"
                  tabIndex={-1}
                >
                  <span aria-hidden className="text-base">
                    {flag(c.code)}
                  </span>
                  <span className="flex-1">{c.name}</span>
                  {selected && (
                    <span aria-hidden className="text-primary">
                      ✓
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
