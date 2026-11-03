import type { ReactNode } from "react";
import { Wordmark } from "./ui";

// Sign-in / sign-up frame: the mark above one white card on the canvas,
// as on MeetPay's sign-in page.
export function AuthCard({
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
    <div className="flex min-h-screen flex-col items-center bg-canvas px-5 pt-[72px] pb-8">
      <Wordmark className="mb-6 text-xl [&_img]:size-10" />
      <div className="flex w-full max-w-[400px] flex-col gap-5 rounded-card border border-line bg-paper p-8 max-[480px]:p-6">
        <div>
          <h1 className="font-bold text-xl leading-[1.2] tracking-[-0.01em] text-pitch">{title}</h1>
          <p className="mt-1 text-ink-2">{subtitle}</p>
        </div>
        {children}
      </div>
      <p className="mt-5 max-w-[400px] text-center text-ink-3 text-sm">{footer}</p>
    </div>
  );
}
