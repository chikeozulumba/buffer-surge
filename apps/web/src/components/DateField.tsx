import { ArrowLeft01Icon, ArrowRight01Icon, Calendar03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { field, input } from "@surge/ui";
import { useId } from "react";
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import "./DateField.css";
import { cn } from "@/lib/utils";

/** "YYYY-MM-DD" ↔ a local Date at midnight, so the calendar shows the same day. */
export function dayToDate(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function dateToDay(d: Date | null): string {
  if (!d) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const MONTH = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });

function NavButton({
  label,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  icon: typeof ArrowLeft01Icon;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      className="grid size-8 place-items-center rounded-control-sm text-ink-2 transition-colors hover:bg-fill-hover hover:text-ink disabled:pointer-events-none disabled:opacity-35"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      <HugeiconsIcon aria-hidden color="currentColor" icon={icon} size={16} strokeWidth={1.8} />
    </button>
  );
}

type Common = {
  label: string;
  error?: string | undefined;
  hint?: string | undefined;
  className?: string;
  minDate?: Date | null | undefined;
  maxDate?: Date | null | undefined;
  placeholder?: string;
  /** Show a time list beside the calendar (times every `timeStep` minutes). */
  withTime?: boolean;
  timeStep?: number;
  /** Part of a from/to pair: highlights the range between the two. */
  range?: { role: "start" | "end"; start: Date | null; end: Date | null };
};

/**
 * A labelled date (or date and time) field on react-datepicker, styled with
 * the Surge tokens: the field is a filled well like every other input; the
 * calendar opens as a popover with the app's own header and day styles.
 */
export function DateField({
  label,
  value,
  onChange,
  error,
  hint,
  className,
  minDate,
  maxDate,
  placeholder,
  withTime = false,
  timeStep = 15,
  range,
}: Common & { value: Date | null; onChange: (d: Date | null) => void }) {
  const id = useId();
  const messageId = `${id}-message`;
  const message = error ?? hint;
  return (
    <div className={cn(field, className)}>
      <label htmlFor={id}>{label}</label>
      <div className="relative">
        <DatePicker
          ariaDescribedBy={message ? messageId : undefined}
          ariaInvalid={error ? "true" : undefined}
          calendarClassName="surge-datepicker"
          className={cn(input(), "pr-10 tabular-nums")}
          dateFormat={withTime ? "d MMM yyyy, HH:mm" : "d MMM yyyy"}
          endDate={range?.end ?? undefined}
          id={id}
          maxDate={maxDate ?? undefined}
          minDate={minDate ?? undefined}
          onChange={(d: Date | null) => onChange(d)}
          placeholderText={placeholder ?? (withTime ? "Pick a date and time" : "Pick a date")}
          popperClassName="surge-datepicker-popper"
          popperPlacement="bottom-start"
          renderCustomHeader={({
            monthDate,
            decreaseMonth,
            increaseMonth,
            prevMonthButtonDisabled,
            nextMonthButtonDisabled,
          }) => (
            <div className="flex items-center justify-between gap-2 px-1 pb-2">
              <NavButton
                disabled={prevMonthButtonDisabled}
                icon={ArrowLeft01Icon}
                label="Previous month"
                onClick={decreaseMonth}
              />
              <span aria-live="polite" className="font-bold font-display text-pitch text-sm">
                {MONTH.format(monthDate)}
              </span>
              <NavButton
                disabled={nextMonthButtonDisabled}
                icon={ArrowRight01Icon}
                label="Next month"
                onClick={increaseMonth}
              />
            </div>
          )}
          selected={value}
          selectsEnd={range?.role === "end"}
          selectsStart={range?.role === "start"}
          showPopperArrow={false}
          showTimeSelect={withTime}
          startDate={range?.start ?? undefined}
          timeCaption="Time"
          timeFormat="HH:mm"
          timeIntervals={timeStep}
          wrapperClassName="block w-full"
        />
        <HugeiconsIcon
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-3"
          color="currentColor"
          icon={Calendar03Icon}
          size={18}
          strokeWidth={1.6}
        />
      </div>
      {message && (
        <span
          className={cn("font-normal text-xs", error ? "text-danger" : "text-ink-3")}
          id={messageId}
        >
          {message}
        </span>
      )}
    </div>
  );
}
