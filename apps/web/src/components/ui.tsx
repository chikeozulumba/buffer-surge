import { alert, pageTitle, spinner } from "@pulse/ui";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { IconAlert } from "./icons";

export function Spinner() {
  return <span aria-label="Loading" className={spinner} role="status" />;
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mt-1 mb-6 flex flex-wrap items-end gap-4">
      {/* Phones: actions go under the title rather than squeezing it. */}
      <div className="min-w-0 flex-1 max-[640px]:basis-full">
        <h1 className={pageTitle}>{title}</h1>
        {description && <p className="mt-1 max-w-[64ch] text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-[46ch] px-6 py-12 text-center text-ink-2">
      <h3 className="mb-1.5 text-md text-ink">{title}</h3>
      {children}
    </div>
  );
}

export function ErrorAlert({ children }: { children: ReactNode }) {
  return (
    <div className={cn(alert("error"), "flex items-start gap-2")} role="alert">
      <span className="mt-[3px] flex-none">
        <IconAlert />
      </span>
      <span>{children}</span>
    </div>
  );
}

// The Pulse mark (public/logo.svg) and name.
export function Wordmark({
  className,
  iconOnly = false,
}: {
  className?: string;
  iconOnly?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 font-display font-bold text-md text-pitch tracking-[-0.01em]",
        className,
      )}
    >
      <img alt="" className="size-7 flex-none" height={28} src="/logo.svg" width={28} />
      {!iconOnly && <span>Pulse</span>}
    </span>
  );
}
