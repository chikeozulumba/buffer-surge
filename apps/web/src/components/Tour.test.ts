import { describe, expect, it, vi } from "vitest";

vi.mock("driver.js/dist/driver.css", () => ({}));
vi.mock("./Tour.css", () => ({}));
const { availableSteps, TOURS } = await import("./Tour");

describe("onboarding tours", () => {
  it("leaves out steps whose element isn't on the page", () => {
    const onPage = new Set(['[data-tour="post-list"]', '[data-tour="nav"]']);
    const el = {} as Element;
    const steps = availableSteps("posts", (s) => (onPage.has(s) ? el : null));
    expect(steps.map((s) => s.title)).toEqual(["Your Buffer posts", "Trends and exports"]);
  });

  it("has a title and a short description for every step", () => {
    for (const steps of Object.values(TOURS)) {
      for (const s of steps) {
        expect(s.title.length).toBeGreaterThan(3);
        expect(s.description.length).toBeLessThan(220);
      }
    }
  });
});
