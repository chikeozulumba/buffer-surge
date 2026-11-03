import { field, input } from "@pulse/ui";
import { type InputHTMLAttributes, useId } from "react";
import { cn } from "@/lib/utils";

// A labelled input with its validation message tied to it (aria-describedby).
export function TextField({
  label,
  error,
  hint,
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; hint?: string }) {
  const id = useId();
  const messageId = `${id}-message`;
  const message = error ?? hint;
  return (
    <label className={cn(field, className)} htmlFor={id}>
      {label}
      <input
        aria-describedby={message ? messageId : undefined}
        aria-invalid={error ? true : undefined}
        className={cn(
          input(),
          error && "border-danger focus:border-danger focus:shadow-[0_0_0_3px_rgb(180_35_24/0.18)]",
        )}
        id={id}
        {...props}
      />
      {message && (
        <span
          className={cn("font-normal text-xs", error ? "text-danger" : "text-ink-3")}
          id={messageId}
        >
          {message}
        </span>
      )}
    </label>
  );
}
