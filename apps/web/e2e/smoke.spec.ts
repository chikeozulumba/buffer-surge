import { expect, test } from "@playwright/test";
import { createDb, schema } from "@surge/db";
import { eq } from "drizzle-orm";

// Must match apps/api/e2e/server.ts.
const EMAIL = "smoke@e2e.surge.dev";
const { db, sql } = createDb(
  process.env.DATABASE_URL ?? "postgres://surge:surge@localhost:5432/surge",
);

const removeUser = () => db.delete(schema.user).where(eq(schema.user.email, EMAIL));

test.beforeAll(removeUser);
test.afterAll(async () => {
  await removeUser();
  await sql.end();
});

/** A channel, a scheduled post and its forecast, as buffer-sync and the ML worker would write them. */
async function seedForecast(userId: string) {
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: "ch_e2e",
      organizationId: "org_e2e",
      name: "smoke.studio",
      service: "instagram",
      timezone: "Europe/London",
    })
    .returning();
  if (!channel) throw new Error("channel");
  const due = new Date(Date.now() + 3 * 86_400_000);
  const [post] = await db
    .insert(schema.posts)
    .values({
      userId,
      channelId: channel.id,
      bufferPostId: "p_e2e",
      organizationId: "org_e2e",
      status: "scheduled",
      service: "instagram",
      text: "Autumn knitwear drops Friday #autumn",
      dueAt: due,
      bufferCreatedAt: new Date(),
      bufferUpdatedAt: new Date(),
      contentHash: "e2e",
    })
    .returning();
  if (!post) throw new Error("post");
  await db.insert(schema.forecasts).values({
    postId: post.id,
    userId,
    contentHash: "e2e",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "channel-baseline",
    targetMetric: "impressions",
    days: Array.from({ length: 8 }, (_, day) => ({
      day,
      p10: 200 * (day + 1),
      p50: 400 * (day + 1),
      p90: 800 * (day + 1),
    })),
    drivers: [{ feature: "history", label: "Based on this channel's last 4 posts", effect: 0 }],
    explanation: "Expect about 3.2k impressions in the first 7 days (likely 1.6k–6.4k).",
    topics: ["autumn", "knitwear"],
    bestSlots: [
      { at: new Date(due.getTime() + 86_400_000).toISOString(), lift: 0.14, basis: "channel" },
    ],
    countryMatches: [{ country: "GB", term: "autumn knitwear", score: 0.6 }],
    matchedTrends: [{ trendId: "t", term: "autumn knitwear", country: "GB", score: 0.6 }],
    dueAt: due,
    llmMode: "offline",
  });
  return post.id;
}

test("sign in with Buffer, open a forecast, download an export", async ({ page }) => {
  // Buffer's authorize page: approve at once and send the browser back with a code.
  await page.route("https://auth.buffer.com/**", async (route) => {
    const u = new URL(route.request().url());
    expect(u.searchParams.get("scope")).toBe("account:read posts:read offline_access");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    const back = new URL(u.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("code", "valid-code");
    back.searchParams.set("state", u.searchParams.get("state") ?? "");
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  await page.route("https://cdn.buffer.com/**", (route) => route.fulfill({ status: 204 }));

  await page.goto("/login");
  await expect(page).toHaveTitle("Sign in · forecast");
  await page.getByRole("button", { name: "Sign in with Buffer" }).click();
  await expect(page).toHaveURL(/\/posts$/);
  await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Posts · forecast");

  const [user] = await db.select().from(schema.user).where(eq(schema.user.email, EMAIL));
  expect(user?.name).toBe("Smoke Tester");
  const postId = await seedForecast(user?.id ?? "");

  await page.goto(`/posts/${postId}`);
  await expect(page.getByRole("heading", { name: "7-day forecast" })).toBeVisible();
  await expect(page).toHaveTitle("Autumn knitwear drops Friday #autumn · forecast");
  await expect(page.getByText("Expect about 3.2k impressions")).toBeVisible();
  await expect(page.getByRole("img", { name: /Cumulative impressions forecast/ })).toBeVisible();
  await expect(page.locator(".recharts-surface")).toBeVisible();
  await expect(page.getByText("+14% vs its time now")).toBeVisible();
  await expect(page.getByRole("list", { name: "Matching trends by country" })).toContainText(
    "autumn knitwear",
  );
  await expect(page.getByRole("heading", { name: "Pre-publish check" })).toBeVisible();

  await page.goto("/exports");
  await expect(page).toHaveTitle("Exports · forecast");
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download CSV" }).click();
  const file = await (await download).path();
  const { readFile } = await import("node:fs/promises");
  expect(await readFile(file, "utf8")).toContain("Autumn knitwear drops Friday #autumn");

  // Sign out ends the session.
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login/);
});
