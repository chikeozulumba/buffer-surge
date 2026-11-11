import { describe, expect, it } from "vitest";
import {
  BUDGET_KEY,
  type BudgetReport,
  budgetLevel,
  createBudget,
  MAX_RATE_LIMIT_DEFERRALS,
  rateLimitDelayMs,
} from "./buffer-budget.ts";

const NOW = new Date("2026-11-11T12:00:00Z");
const DAY = 86_400;
const MONTH = 2_592_000;

const report = (
  windows: { window: number; quota: number; remaining: number; resetIn: number }[],
  at = NOW.getTime(),
): BudgetReport => ({ at, windows });

describe("budgetLevel", () => {
  it("is ok with no report, or when spending is on pace", () => {
    expect(budgetLevel(null, NOW)).toBe("ok");
    // Half the day gone, half the quota left.
    expect(
      budgetLevel(report([{ window: DAY, quota: 500, remaining: 250, resetIn: DAY / 2 }]), NOW),
    ).toBe("ok");
  });

  it("is tight when a day or month window is spent faster than it lasts", () => {
    // 20 days left of 30 (67%), but only 40% of the quota.
    expect(
      budgetLevel(
        report([{ window: MONTH, quota: 15_000, remaining: 6_000, resetIn: 20 * DAY }]),
        NOW,
      ),
    ).toBe("tight");
  });

  it("ignores pace on the 15-minute window, but not running low", () => {
    const short = (remaining: number) =>
      report([{ window: 900, quota: 100, remaining, resetIn: 800 }]);
    expect(budgetLevel(short(30), NOW)).toBe("ok");
    expect(budgetLevel(short(5), NOW)).toBe("low");
  });

  it("is low below 10% of any window", () => {
    expect(
      budgetLevel(
        report([
          { window: 900, quota: 100, remaining: 90, resetIn: 100 },
          { window: MONTH, quota: 15_000, remaining: 1_000, resetIn: DAY },
        ]),
        NOW,
      ),
    ).toBe("low");
  });

  it("forgets windows that have reset since the report", () => {
    const old = report(
      [{ window: DAY, quota: 500, remaining: 0, resetIn: 3600 }],
      NOW.getTime() - 2 * 3600_000,
    );
    expect(budgetLevel(old, NOW)).toBe("ok");
  });
});

describe("createBudget", () => {
  it("records the latest report in Redis and reads its level back", async () => {
    const kv = new Map<string, string>();
    const ttls: number[] = [];
    const budget = createBudget(
      {
        get: async (k) => kv.get(k) ?? null,
        set: async (k, v, _mode, ttl) => {
          kv.set(k, v);
          ttls.push(ttl);
          return "OK";
        },
      },
      () => NOW,
    );
    expect(await budget.level()).toBe("ok");
    budget.record([{ window: DAY, quota: 500, remaining: 10, resetIn: 7200 }]);
    await Promise.resolve();
    expect(kv.has(BUDGET_KEY)).toBe(true);
    expect(ttls).toEqual([7200]);
    expect(await budget.level()).toBe("low");
  });

  it("treats an unreadable store as ok rather than stopping syncs", async () => {
    const budget = createBudget({
      get: async () => {
        throw new Error("down");
      },
      set: async () => "OK",
    });
    expect(await budget.level()).toBe("ok");
  });
});

describe("rateLimitDelayMs", () => {
  it("waits Retry-After plus bounded jitter", () => {
    expect(rateLimitDelayMs(100, 0, () => 0)).toBe(101_000);
    expect(rateLimitDelayMs(100, 0, () => 1)).toBe(116_000); // 5 s + 10% of 100 s
    expect(rateLimitDelayMs(3600, 0, () => 1)).toBe(3_661_000); // jitter capped at 60 s
    expect(rateLimitDelayMs(undefined, 0, () => 0)).toBe(901_000);
  });

  it("gives up after the cap, or when the lockout is longer than 6 hours", () => {
    expect(rateLimitDelayMs(60, MAX_RATE_LIMIT_DEFERRALS)).toBeNull();
    expect(rateLimitDelayMs(DAY, 0)).toBeNull();
  });
});
