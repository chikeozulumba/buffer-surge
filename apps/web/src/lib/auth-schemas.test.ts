import { describe, expect, it } from "vitest";
import { signUpSchema } from "./auth-schemas.ts";

describe("signUpSchema", () => {
  const valid = { name: "Ada Lovelace", email: "ada@example.com", password: "12345678" };

  it("accepts a valid sign-up", () => {
    expect(signUpSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ["empty name", { name: "  " }],
    ["name over 100", { name: "a".repeat(101) }],
    ["bad email", { email: "nope" }],
    ["short password", { password: "1234567" }],
    ["long password", { password: "a".repeat(129) }],
  ])("rejects %s", (_label, patch) => {
    expect(signUpSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
});
