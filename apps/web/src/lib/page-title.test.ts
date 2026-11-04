import { describe, expect, it } from "vitest";
import { pageTitle, postTitle } from "./page-title";

describe("page titles", () => {
  it("names the page, then the product", () => {
    expect(pageTitle("Posts")).toEqual({ meta: [{ title: "Posts · forecast" }] });
    expect(pageTitle()).toEqual({ meta: [{ title: "forecast" }] });
  });

  it("uses the start of a post's text, else its channel", () => {
    expect(postTitle("Autumn   knitwear\ndrops Friday", "studio")).toBe(
      "Autumn knitwear drops Friday",
    );
    expect(postTitle("x".repeat(60), "studio")).toBe(`${"x".repeat(40)}…`);
    expect(postTitle("  ", "studio")).toBe("studio");
  });
});
