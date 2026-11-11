import type { RateLimitWindow } from "@surge/buffer-client";
import { z } from "zod";

/**
 * Buffer's app-client budget (15 min, 24 h and 30 days; base plus a little per
 * authorized user) is shared by every connection. Each Buffer response reports
 * what's left; the worker keeps the latest report and paces buffer-sync by it.
 */
export const BUDGET_KEY = "buffer:rate-limit";

/** "ok": normal cadence. "tight": spending faster than the window can sustain. "low": nearly out. */
export type BudgetLevel = "ok" | "tight" | "low";

/** Below this share of any window, only first syncs run (Buffer's CLI warns at 10%). */
export const LOW_SHARE = 0.1;
/** Burst allowed ahead of an even pace before slowing down, as a share of the window's quota. */
export const PACE_SLACK = 0.1;
/** The 15-minute window refills quickly: it only counts towards "low", never "tight". */
const SHORT_WINDOW_S = 900;

const stored = z.object({
  at: z.number(),
  windows: z.array(
    z.object({ window: z.number(), quota: z.number(), remaining: z.number(), resetIn: z.number() }),
  ),
});
export type BudgetReport = z.infer<typeof stored>;

export function budgetLevel(report: BudgetReport | null, now: Date): BudgetLevel {
  if (!report) return "ok";
  const elapsed = (now.getTime() - report.at) / 1000;
  let level: BudgetLevel = "ok";
  for (const w of report.windows) {
    if (elapsed >= w.resetIn) continue; // that window has reset since the report
    const left = w.remaining / w.quota;
    if (left < LOW_SHARE) return "low";
    if (w.window <= SHORT_WINDOW_S) continue;
    // Even pace: the share left should be at least the share of time left.
    const timeLeft = (w.resetIn - elapsed) / w.window;
    if (left < timeLeft - PACE_SLACK) level = "tight";
  }
  return level;
}

type BudgetStore = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
};

export function createBudget(redis: BudgetStore, now = () => new Date()) {
  return {
    /** Keep the latest report (best-effort: a Redis hiccup mustn't fail a sync). */
    record(windows: RateLimitWindow[]): void {
      const report: BudgetReport = { at: now().getTime(), windows };
      const ttl = Math.max(60, Math.ceil(Math.max(...windows.map((w) => w.resetIn))));
      redis.set(BUDGET_KEY, JSON.stringify(report), "EX", ttl).catch((err: unknown) => {
        console.warn(`buffer budget: couldn't record rate limits: ${String(err)}`);
      });
    },
    async level(): Promise<BudgetLevel> {
      try {
        const raw = await redis.get(BUDGET_KEY);
        const report = raw ? stored.safeParse(JSON.parse(raw)) : null;
        return budgetLevel(report?.success ? report.data : null, now());
      } catch {
        return "ok";
      }
    },
  };
}
export type Budget = ReturnType<typeof createBudget>;

/** A 429'd sync waits out Retry-After at most this many times... */
export const MAX_RATE_LIMIT_DEFERRALS = 5;
/** ...and never longer than this; a longer lockout (the 24 h or 30-day window) fails the job. */
export const MAX_RATE_LIMIT_WAIT_S = 6 * 60 * 60;

/**
 * How long a rate-limited sync should wait: Buffer's Retry-After plus random
 * jitter (so jobs don't all come back at the same second), or null when the
 * caps are reached and the failure should surface instead.
 */
export function rateLimitDelayMs(
  retryAfter: number | undefined,
  deferrals: number,
  random: () => number = Math.random,
): number | null {
  if (deferrals >= MAX_RATE_LIMIT_DEFERRALS) return null;
  const wait = retryAfter ?? 15 * 60;
  if (wait > MAX_RATE_LIMIT_WAIT_S) return null;
  const jitter = random() * Math.min(60, 5 + wait * 0.1);
  return Math.round((wait + 1 + jitter) * 1000);
}
