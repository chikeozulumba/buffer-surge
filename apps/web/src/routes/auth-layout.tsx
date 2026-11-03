import type { ReactNode } from "react";

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <main className="flex min-h-svh items-center justify-center bg-muted/40 px-4 py-12">
      <div className="w-full max-w-sm">
        <p className="mb-8 font-semibold text-lg tracking-tight">Pulse</p>
        <h1 className="font-semibold text-2xl tracking-tight">{title}</h1>
        <p className="mt-1 mb-6 text-muted-foreground text-sm">{subtitle}</p>
        {children}
        <p className="mt-6 text-muted-foreground text-sm">{footer}</p>
      </div>
    </main>
  );
}
