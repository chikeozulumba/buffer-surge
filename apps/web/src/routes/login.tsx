import type { PostSummary } from "@surge/shared/posts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { BufferSignInButton, signInErrorMessage } from "@/components/BufferSignIn";
import { RangeBar, type RangeScale } from "@/components/posts";
import { Wordmark } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { PRIVACY_URL, TERMS_URL } from "@/lib/site";

const safePath = (p: string | undefined) =>
  p?.startsWith("/") && !p.startsWith("//") && !p.startsWith("/\\") ? p : "/posts";

// An example week, drawn with the same range bars as the posts list.
// Labelled as an example on the page; not anyone's data.
const EXAMPLE: { text: string; when: string; forecast: NonNullable<PostSummary["forecast"]> }[] = [
  {
    text: "Autumn collection drops Friday. New knitwear, made in Leeds.",
    when: "Fri 10:00",
    forecast: { p10: 1100, p50: 2400, p90: 4800, metric: "impressions" },
  },
  {
    text: "Behind the scenes: dye day at the studio",
    when: "Sat 18:30",
    forecast: { p10: 420, p50: 960, p90: 1900, metric: "impressions" },
  },
  {
    text: "Ask us anything about wool, live at 6pm",
    when: "Sun 18:00",
    forecast: { p10: 2300, p50: 5100, p90: 9800, metric: "impressions" },
  },
];
const EXAMPLE_SCALE: RangeScale = { lo: 400, hi: 10_000 };

function ExampleWeek() {
  return (
    <figure className="m-0 w-full max-w-[440px]">
      <figcaption className="mb-4">
        <p className="font-bold font-display text-lg text-pitch">An example week</p>
        <p className="text-ink-2 text-sm">
          Each post's likely first-week reach, with the median marked.
        </p>
      </figcaption>
      <ul className="flex flex-col gap-2">
        {EXAMPLE.map((p) => (
          <li className="rounded-tile bg-paper p-4" key={p.text}>
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <p className="line-clamp-1 text-sm">{p.text}</p>
              <span className="flex-none text-ink-3 text-xs tabular-nums">{p.when}</span>
            </div>
            <RangeBar forecast={p.forecast} scale={EXAMPLE_SCALE} />
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function LoginPage({
  redirectTo,
  error,
  deleted,
  mode = "sign-in",
}: {
  redirectTo?: string | undefined;
  error?: string | undefined;
  /** Just deleted their account: say so once. */
  deleted?: boolean | undefined;
  mode?: "sign-in" | "sign-up";
}) {
  const navigate = useNavigate();

  // Show a failed sign-in once, then drop ?error from the URL.
  useEffect(() => {
    if (!error) return;
    toast.error("Couldn't sign you in", {
      id: "sign-in-error",
      description: signInErrorMessage(error),
    });
    void navigate({
      to: "/login",
      search: (prev) => ({ ...prev, error: undefined }),
      replace: true,
    });
  }, [error, navigate]);

  useEffect(() => {
    if (!deleted) return;
    toast.success("Your account was deleted", {
      id: "account-deleted",
      description: "Forecast no longer holds your data. Your Buffer account is unchanged.",
    });
    void navigate({
      to: "/login",
      search: (prev) => ({ ...prev, deleted: undefined }),
      replace: true,
    });
  }, [deleted, navigate]);

  return (
    <div className="grid min-h-screen grid-cols-[minmax(0,1fr)_minmax(0,1fr)] bg-paper max-[960px]:grid-cols-1">
      <main className="flex flex-col justify-between px-[clamp(24px,6vw,88px)] py-10">
        <Wordmark height={32} />
        <div className="my-16 max-w-[440px] max-[960px]:my-12">
          <h1 className="font-bold font-display text-[clamp(34px,4.2vw,48px)] text-pitch leading-[1.05] tracking-[-0.03em]">
            {mode === "sign-up"
              ? "Forecast your Buffer posts before they go out."
              : "Know how a post will do before it goes out."}
          </h1>
          <p className="mt-4 max-w-[38ch] text-ink-2 text-md leading-relaxed">
            Forecast reads your Buffer queue and predicts each post's first week, with what drives
            it and the best times to post.
          </p>
          <div className="mt-8 max-w-[320px]">
            <BufferSignInButton redirectTo={safePath(redirectTo)} />
          </div>
          <p className="mt-4 max-w-[38ch] text-ink-3 text-sm">
            {mode === "sign-up" ? "Your first sign-in creates your Forecast account. " : ""}
            Read-only: Forecast never posts or changes anything in Buffer.
          </p>
        </div>
        <p className="text-ink-3 text-xs">
          Forecasts are estimates from your own posts and live trends. By signing in you agree to
          the{" "}
          <a className="underline underline-offset-2 hover:text-pitch" href={TERMS_URL}>
            terms
          </a>{" "}
          and{" "}
          <a className="underline underline-offset-2 hover:text-pitch" href={PRIVACY_URL}>
            privacy policy
          </a>
          . Forecast is an independent product built on the Buffer API. It isn't made, endorsed or
          sponsored by Buffer.
        </p>
      </main>
      <aside
        aria-label="Example forecasts"
        className="flex items-center justify-center bg-highlight px-[clamp(24px,5vw,72px)] py-12"
      >
        <ExampleWeek />
      </aside>
    </div>
  );
}
