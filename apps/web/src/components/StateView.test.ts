import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ApiError } from "@/lib/api";
import { errorState } from "./StateView";

describe("error states", () => {
  it("names what went wrong and the next step", () => {
    expect(errorState(new ApiError(404, "x"))).toMatchObject({ art: "not-found", retry: false });
    expect(errorState(new TypeError("Failed to fetch"))).toMatchObject({
      art: "offline",
      title: "Can't reach Forecast",
      retry: true,
    });
    expect(errorState(new ApiError(500, "x"), false).title).toBe("You're offline");
    expect(errorState(new ApiError(502, "x"))).toMatchObject({
      title: "Forecast hit a problem",
      retry: true,
    });
    const zod = z.object({ a: z.string() }).safeParse({});
    expect(errorState(zod.error)).toMatchObject({ art: "error", reload: true, retry: false });
    expect(errorState(new Error("?"))).toMatchObject({ art: "error", retry: true, reload: true });
  });
});
