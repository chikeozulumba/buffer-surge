import { expect, test } from "@playwright/test";
import { createDb, schema } from "@surge/db";
import { eq } from "drizzle-orm";

// Set E2E_SHOTS=<dir> to save screenshots of the main screens.
let tourPostId = "";

const shot = async (page: import("@playwright/test").Page, name: string) => {
  if (!process.env.E2E_SHOTS) return;
  await page.waitForTimeout(400); // let colour transitions settle
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
};

// Must match apps/api/e2e/server.ts.
const EMAIL = "smoke@e2e.surge.dev";
const { db, sql } = createDb(
  process.env.DATABASE_URL ?? "postgres://surge:surge@localhost:5432/surge",
);

const E2E_TERM = "e2e autumn knitwear";
const E2E_X_TERM = "e2e cosy season";
const removeUser = async () => {
  await db.delete(schema.user).where(eq(schema.user.email, EMAIL));
  await db.delete(schema.trendSeries).where(eq(schema.trendSeries.normalizedTerm, E2E_TERM));
  await db.delete(schema.trends).where(eq(schema.trends.normalizedTerm, E2E_TERM));
  await db.delete(schema.trends).where(eq(schema.trends.normalizedTerm, E2E_X_TERM));
  await db.delete(schema.trends).where(eq(schema.trends.normalizedTerm, "knitwear e2e x"));
};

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
      isCustomScheduled: false, // Buffer's queue picked the time
      shareMode: "addToQueue",
      bufferCreatedAt: new Date(),
      bufferUpdatedAt: new Date(),
      contentHash: "e2e",
    })
    .returning();
  if (!post) throw new Error("post");
  // A trend the post matches, with a day of rising search traffic.
  const [trend] = await db
    .insert(schema.trends)
    .values({
      source: "google_rss",
      country: "GB",
      term: "autumn knitwear",
      normalizedTerm: E2E_TERM,
      approxTraffic: 5000,
      startedAt: new Date(Date.now() - 30 * 3_600_000),
      firstSeenAt: new Date(Date.now() - 30 * 3_600_000),
      lastSeenAt: new Date(),
      expiresAt: new Date(Date.now() + 2 * 3_600_000),
    })
    .returning();
  await db.insert(schema.trendSeries).values(
    [30, 24, 18, 12, 6, 1].map((h, i) => ({
      ts: new Date(Date.now() - h * 3_600_000),
      source: "google_rss",
      country: "GB",
      normalizedTerm: E2E_TERM,
      value: [1000, 1200, 1100, 1900, 2600, 3400][i] ?? 0,
    })),
  );
  // An earlier, lower estimate, so "Forecast changes" has something to show.
  await db.insert(schema.forecasts).values({
    postId: post.id,
    userId,
    contentHash: "e2e-old",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "service-prior",
    targetMetric: "impressions",
    days: Array.from({ length: 8 }, (_, day) => ({
      day,
      p10: 150 * (day + 1),
      p50: 300 * (day + 1),
      p90: 700 * (day + 1),
    })),
    drivers: [],
    explanation: "",
    topics: [],
    llmMode: "offline",
    createdAt: new Date(Date.now() - 2 * 86_400_000),
  });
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
    countryScores: [
      { country: "GB", fit: 0.6, term: "autumn knitwear" },
      { country: "NG", fit: 0.2, term: null },
    ],
    matchedTrends: [
      { trendId: trend?.id ?? "", term: "autumn knitwear", country: "GB", score: 0.6 },
    ],
    dueAt: due,
    llmMode: "offline",
  });
  // Caption ideas, as the ML worker would write them for this content.
  await db.insert(schema.captionVariants).values({
    postId: post.id,
    userId,
    contentHash: "e2e",
    targetMetric: "impressions",
    original: { p10: 1600, p50: 3200, p90: 6400 },
    variants: [
      {
        text: "Autumn knitwear drops Friday. Which colour are you after? #autumn",
        angle: "Ends with a question",
        changes: ["Asks a question"],
        lift: 0.041,
        p10: 1666,
        p50: 3331,
        p90: 6662,
        sensitive: false,
        sensitiveReason: null,
        trendFit: 0.6,
      },
    ],
    basis: "typical",
    llmMode: "offline",
  });
  // Three media files (inline SVG tiles, no network) on the scheduled post.
  const tile = (hex: string) =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${hex}"/></svg>`)}`;
  await db
    .update(schema.posts)
    .set({
      assets: ["#7c4ddf", "#0d9488", "#f2c200"].map((hex, i) => ({
        type: "image",
        mimeType: "image/png",
        source: `https://example.com/${i}.png`,
        thumbnail: tile(hex),
      })),
    })
    .where(eq(schema.posts.id, post.id));
  // A second channel, so the next post goes out on two channels at once (one row).
  const [facebook] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: "ch_e2e_fb",
      organizationId: "org_e2e",
      name: "Smoke Studio",
      service: "facebook",
    })
    .returning();
  let tourPost: typeof post | undefined;
  // A few more, so the list's range bars have something to compare.
  for (const [i, [status, scale]] of (
    [
      ["sent", 0.3],
      ["draft", 2.5],
      ["sent", 1.2],
    ] as const
  ).entries()) {
    const at = new Date(Date.now() - (i + 1) * 86_400_000);
    const [extra] = await db
      .insert(schema.posts)
      .values({
        userId,
        channelId: channel.id,
        bufferPostId: `p_e2e_${i}`,
        organizationId: "org_e2e",
        status,
        service: "instagram",
        text:
          [
            "Studio tour: how a jumper gets made",
            "Draft: winter colours poll",
            "Behind the scenes with our knitters",
          ][i] ?? "",
        sentAt: status === "sent" ? at : null,
        bufferCreatedAt: at,
        bufferUpdatedAt: at,
        contentHash: `e2e${i}`,
      })
      .returning();
    if (!extra) continue;
    if (i === 0) tourPost = extra;
    if (i === 0 && facebook) {
      // The same post, same time, on Facebook too.
      await db.insert(schema.posts).values({
        userId,
        channelId: facebook.id,
        bufferPostId: "p_e2e_fb",
        organizationId: "org_e2e",
        status,
        service: "facebook",
        text: "Studio tour: how a jumper gets made",
        sentAt: at,
        bufferCreatedAt: at,
        bufferUpdatedAt: at,
        contentHash: "e2e-fb",
      });
    }
    await db.insert(schema.forecasts).values({
      postId: extra.id,
      userId,
      contentHash: `e2e${i}`,
      reason: "new",
      modelVersion: "baseline-v1",
      method: "channel-baseline",
      targetMetric: "impressions",
      days: Array.from({ length: 8 }, (_, day) => ({
        day,
        p10: 200 * scale * (day + 1),
        p50: 400 * scale * (day + 1),
        p90: 900 * scale * (day + 1),
      })),
      drivers: [],
      explanation: "",
      topics: [],
      llmMode: "offline",
    });
  }
  const extra0 = tourPost;
  if (!extra0) throw new Error("tour post");
  // The tour post on X and TikTok too, so the Channels tab has a split to show.
  // X's forecast drew on an X trend: the breakdown takes that lift out.
  const [xTrend] = await db
    .insert(schema.trends)
    .values({
      source: "x",
      country: "GB",
      term: "#knitwear",
      normalizedTerm: "knitwear e2e x",
      startedAt: new Date(),
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      expiresAt: new Date(Date.now() + 3 * 3_600_000),
    })
    .returning();
  for (const [service, name, d7, extra] of [
    ["twitter", "smokestudio", 3600, true],
    ["tiktok", "smoke.studio", 2400, false],
  ] as const) {
    const [ch] = await db
      .insert(schema.bufferChannels)
      .values({
        userId,
        bufferChannelId: `ch_e2e_${service}`,
        organizationId: "org_e2e",
        name,
        service,
      })
      .returning();
    if (!ch) continue;
    const [sib] = await db
      .insert(schema.posts)
      .values({
        userId,
        channelId: ch.id,
        bufferPostId: `p_e2e_${service}`,
        organizationId: "org_e2e",
        status: "sent",
        service,
        text: extra0.text,
        sentAt: extra0.sentAt,
        bufferCreatedAt: extra0.bufferCreatedAt,
        bufferUpdatedAt: extra0.bufferCreatedAt,
        contentHash: `e2e-${service}`,
      })
      .returning();
    if (!sib) continue;
    await db.insert(schema.forecasts).values({
      postId: sib.id,
      userId,
      contentHash: `e2e-${service}`,
      reason: "new",
      modelVersion: "v1",
      method: "lightgbm",
      targetMetric: service === "tiktok" ? "views" : "impressions",
      days: Array.from({ length: 8 }, (_, day) => ({
        day,
        p10: (d7 / 2) * (day / 7),
        p50: d7 * (day / 7),
        p90: d7 * 2 * (day / 7),
      })),
      sources: extra
        ? ["google_trends", "channel_history", "x"]
        : ["google_trends", "channel_history"],
      drivers: extra ? [{ feature: "trend", label: "Matches a current trend", effect: 0.5 }] : [],
      matchedTrends:
        extra && xTrend
          ? [{ trendId: xTrend.id, term: "#knitwear", country: "GB", score: 0.7 }]
          : [],
      explanation: "",
      topics: [],
      llmMode: "offline",
    });
  }
  tourPostId = extra0.id;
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

  // First run: pick target countries (1–5) before anything else.
  await expect(page).toHaveURL(/\/welcome/);
  await expect(page).toHaveTitle("Welcome · forecast");
  const combo = page.getByRole("combobox", { name: "Target countries" });
  for (const chip of await page.getByRole("button", { name: /^Remove / }).all()) await chip.click();
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await combo.fill("united k");
  await combo.press("Enter");
  await combo.fill("keny");
  await page.getByRole("option", { name: /Kenya/ }).click();
  await combo.fill("nige");
  await combo.press("ArrowDown"); // Niger → Nigeria
  await combo.press("Enter");
  await expect(page.getByRole("list", { name: "Chosen countries" })).toHaveText(
    /United Kingdom.*Kenya.*Nigeria/,
  );
  await combo.fill("a");
  await shot(page, "welcome-open");
  await combo.press("Escape");
  await page.getByRole("button", { name: "Remove Kenya" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/posts/);
  await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Posts · forecast");

  const [user] = await db.select().from(schema.user).where(eq(schema.user.email, EMAIL));
  expect(user?.name).toBe("Smoke Tester");
  const [prefs] = await db
    .select()
    .from(schema.userPreferences)
    .where(eq(schema.userPreferences.userId, user?.id ?? ""));
  expect(prefs?.targetCountries).toEqual(["GB", "NG"]);
  const postId = await seedForecast(user?.id ?? "");
  // An anonymised benchmark group for Instagram (normally rebuilt nightly by the worker).
  await db.delete(schema.benchmarks).where(eq(schema.benchmarks.service, "instagram"));
  await db.insert(schema.benchmarks).values({
    service: "instagram",
    metric: "impressions",
    contentType: "any",
    daypart: "any",
    accounts: 23,
    posts: 410,
    p25: 1800,
    p50: 2900,
    p75: 4600,
    computedAt: new Date(),
  });

  // Posts: a grid of cards; a card opens the post's summary in a modal.
  await page.reload();
  // First visit with posts: the onboarding tour starts on its own.
  const popover = page.locator(".driver-popover.forecast-tour");
  await expect(popover.getByText("Your Buffer posts")).toBeVisible();
  // Steps whose element isn't on the page are left out, so the total varies.
  await expect(popover.getByText(/^1 of \d$/)).toBeVisible();
  await shot(page, "tour-posts");
  await popover.getByRole("button", { name: "Next" }).click();
  await expect(popover.getByText("The 7-day forecast")).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await shot(page, "tour-posts-dark");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect
    .poll(async () => {
      const [p] = await db
        .select({ toursSeen: schema.userPreferences.toursSeen })
        .from(schema.userPreferences)
        .where(eq(schema.userPreferences.userId, user?.id ?? ""));
      return p?.toursSeen;
    })
    .toEqual(["posts"]);
  // The card: the most likely 7-day total, big, over the most it's likely to reach.
  const card = page.getByRole("listitem").filter({ hasText: "Autumn knitwear" });
  await expect(card.getByRole("img", { name: /^Forecast: about 3\.2K/ })).toBeVisible();
  // What the number rests on, on every card.
  await expect(card.getByText("From this channel's results, adjusted for this post")).toBeVisible();
  await card.getByRole("link").click();
  const summaryDialog = page.getByRole("dialog", { name: "smoke.studio" });
  const summary = summaryDialog.getByRole("region", { name: "Post summary" });
  await expect(summary.getByText("3.2k")).toBeVisible();
  await expect(summary.getByRole("img", { name: "United Kingdom: 60% trend fit" })).toBeVisible();
  await expect(summary.getByRole("img", { name: "Nigeria: 20% trend fit" })).toBeVisible();
  await expect(summaryDialog.getByText(/^Instagram posts usually get/)).toContainText(
    "1.8K–4.6K impressions in 7 days. Yours is forecast within it.",
  );
  await expect(summaryDialog.getByText("Anonymised, from 23 accounts")).toBeVisible();
  await shot(page, "post-summary");
  // Each country opens its own analysis. Nigeria's is already made (seeded here).
  await db.insert(schema.countryAnalyses).values({
    postId,
    userId: user?.id ?? "",
    country: "NG",
    contentHash: "e2e",
    summary: "It goes out in the daytime in Nigeria, but nothing trending there is close to it.",
    factors: [
      {
        kind: "timing",
        title: "Daytime there",
        detail: "It goes out while most people there are awake.",
        effect: "helps",
      },
      {
        kind: "politics",
        title: "Politics in the news",
        detail:
          "“Senate budget vote” is trending there. Check the post doesn't read as taking a side.",
        effect: "watch",
      },
    ],
    trends: [
      { term: "Super Eagles", source: "x", volume: 96400, similarity: 0.12, matched: false },
      { term: "senate budget", source: "google", volume: 2000, similarity: 0.05, matched: false },
    ],
    llmMode: "offline",
  });
  // Country context the worker would fetch: a holiday on the post's day, and a headline.
  const [seeded] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  const lagosDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(
    seeded?.dueAt ?? new Date(),
  );
  await db.delete(schema.publicHolidays).where(eq(schema.publicHolidays.country, "NG"));
  await db.delete(schema.newsEvents).where(eq(schema.newsEvents.country, "NG"));
  await db.insert(schema.publicHolidays).values({
    country: "NG",
    date: lagosDay,
    name: "Smoke Test Day",
    localName: "Smoke Test Day",
    national: true,
    fetchedAt: new Date(),
  });
  await db.insert(schema.newsEvents).values({
    country: "NG",
    category: "politics",
    title: "Senate passes 2027 budget",
    url: "https://news.example/ng-budget",
    domain: "news.example",
    language: "English",
    seenAt: new Date(),
    fetchedAt: new Date(),
  });
  // A connected Instagram account's audience (normally synced by the worker).
  const [ig] = await db
    .insert(schema.audienceConnections)
    .values({
      userId: user?.id ?? "",
      platform: "instagram",
      externalId: "1784",
      accountName: "@smoke.studio",
      accessToken: "not-a-real-token",
      status: "ok",
    })
    .returning();
  await db.insert(schema.audienceSnapshots).values({
    connectionId: ig?.id ?? "",
    userId: user?.id ?? "",
    basis: "followers",
    countries: [
      { key: "GB", share: 0.62 },
      { key: "NG", share: 0.18 },
    ],
    ages: [{ key: "25-34", share: 0.48 }],
    genders: [{ key: "female", share: 0.64 }],
    fetchedAt: new Date(),
  });
  await summaryDialog.getByRole("button", { name: /^Nigeria: see how/ }).click();
  const nigeria = summaryDialog.getByRole("region", { name: "Nigeria analysis" });
  await expect(nigeria.getByText("Politics in the news")).toBeVisible();
  await expect(nigeria.getByText("96.4K posts")).toBeVisible();
  await expect(nigeria.getByRole("region", { name: "Nigeria at a glance" })).toContainText(
    "Use the internet",
  );
  await expect(nigeria.getByRole("region", { name: "Your audience in Nigeria" })).toContainText(
    "18% of your Instagram followers (@smoke.studio), 2nd biggest",
  );
  await expect(nigeria.getByText("Public holiday that day: Smoke Test Day")).toBeVisible();
  await expect(
    nigeria.getByRole("region", { name: "In the news in Nigeria" }).getByRole("link"),
  ).toHaveText("Senate passes 2027 budget");
  await expect(nigeria.getByText("Nigerian Pidgin")).toBeVisible();
  await shot(page, "country-analysis");
  await nigeria.getByRole("button", { name: "All countries" }).click();
  await expect(summaryDialog.getByRole("button", { name: /^Nigeria: see how/ })).toBeFocused();
  // No analysis yet for the UK: opening it asks for one.
  await summaryDialog.getByRole("button", { name: /^United Kingdom: see how/ }).click();
  await expect(
    summaryDialog.getByRole("status").filter({ hasText: "Reading the trends in United Kingdom" }),
  ).toBeVisible();
  await summaryDialog.getByRole("button", { name: "All countries" }).click();
  // The way into the full forecast is at the bottom of the modal.
  await expect(summaryDialog.getByRole("link", { name: "Open full forecast" })).toHaveAttribute(
    "href",
    `/posts/${postId}`,
  );
  await summaryDialog.getByRole("button", { name: "Close" }).click();
  await expect(summaryDialog).toBeHidden();
  await expect(page).not.toHaveURL(/post=/);
  await expect(page.getByRole("combobox", { name: "Status" })).toBeVisible();
  // Not clicked here: it would queue a real buffer-sync job with the fixture tokens.
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  // The same post on several channels is one row (Instagram, Facebook, X, TikTok).
  const tour = page.getByRole("listitem").filter({ hasText: "Studio tour" });
  await expect(tour).toHaveCount(1);
  await expect(tour).toContainText("across 4 channels");
  // Several media files: a stack with the count, fanning out when clicked.
  const stack = page.getByRole("button", { name: "Show 3 media files" });
  await expect(stack).toHaveAttribute("aria-expanded", "false");
  await stack.click();
  await expect(page.getByRole("button", { name: "Hide 3 media files" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await shot(page, "posts");
  await tour.getByRole("link").click();
  await expect(page.getByRole("navigation", { name: "Channels for this post" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await shot(page, "posts-dark");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });

  await page.goto(`/posts/${postId}`);
  await expect(page.getByRole("heading", { name: "7-day forecast" }).first()).toBeVisible();
  // The post page has its own short tour, once.
  await expect(popover.getByText("At a glance")).toBeVisible();
  await shot(page, "tour-post");
  await popover.getByRole("button", { name: "Close" }).click();
  await expect(popover).toBeHidden();
  const strip = page.getByRole("region", { name: "Post summary" });
  await expect(strip.getByRole("heading", { name: "Forecast changes" })).toBeVisible();
  await expect(strip.getByText("+33%")).toBeVisible(); // 3.2k vs the first 2.4k
  await expect(
    strip.getByRole("heading", { name: "“autumn knitwear” in United Kingdom" }),
  ).toBeVisible();
  // Below the cards, tabs: Overview (the default) has the forecast and the post.
  const tabs = page.getByRole("tablist", { name: "Post details" });
  await expect(tabs.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("region", { name: "This post" })).toContainText("Autumn knitwear");
  // Forecasts: the default listed, and a dialog to make another.
  const forecasts = page.getByRole("region", { name: "Forecasts" });
  await expect(forecasts.getByRole("tab", { name: /7-day forecast/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await forecasts.getByRole("button", { name: "New forecast" }).click();
  const dialog = page.getByRole("dialog", { name: "New forecast" });
  await dialog.getByText("30 days").click();
  await expect(dialog.getByText(/later days extend its curve/)).toBeVisible();
  // X trends are a source like the others, on by default.
  const xSource = dialog.getByRole("checkbox", { name: /X \(Twitter\) trends/ });
  await expect(xSource).toBeEnabled();
  await expect(xSource).toBeChecked();
  await shot(page, "new-forecast");
  await dialog.getByRole("button", { name: "Cancel" }).click(); // generating would queue a real job
  await expect(page.getByText("Expect about 3.2k impressions")).toBeVisible();
  await expect(page.getByRole("img", { name: /Cumulative impressions forecast/ })).toBeVisible();
  await expect(page.locator(".recharts-surface")).toBeVisible();
  // The recommendation isn't repeated in the Overview's forecast.
  await expect(page.getByRole("region", { name: "Recommendation" })).toHaveCount(0);

  // Insights: drivers, where it's trending, and trend fit per country (arrow keys move tabs).
  await tabs.getByRole("tab", { name: "Overview" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Insights" })).toBeFocused();
  await expect(page).toHaveURL(/tab=insights/);
  await expect(page.getByRole("heading", { name: "What drives it" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Matching trends by country" })).toContainText(
    "autumn knitwear",
  );
  await expect(page.getByRole("region", { name: "Trend fit by country" })).toBeVisible();
  await shot(page, "post-insights");

  // Recommendations: the change that helps most, better times and caption ideas.
  await tabs.getByRole("tab", { name: "Recommendations" }).click();
  await expect(page).toHaveURL(/tab=recommendations/);
  // The forecast's recommendation: reschedule, with that action highlighted.
  const rec = page.getByRole("region", { name: "Recommendation" });
  await expect(rec.getByText("Recommended: reschedule")).toBeVisible();
  const changeTime = rec.getByRole("button", { name: "Change scheduled time" });
  await expect(changeTime).toHaveClass(/animate-cta-glow/);
  await expect(rec.getByRole("button", { name: "Edit post content" })).not.toHaveClass(
    /animate-cta-glow/,
  );
  // Buffer picked the time, so changing it asks first.
  await changeTime.click();
  const confirm = page.getByRole("dialog", { name: "Buffer picked this time" });
  await expect(confirm).toBeVisible();
  await shot(page, "confirm-time");
  await confirm.getByRole("button", { name: "Keep Buffer's time" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("+14% vs its time now")).toBeVisible();
  // Caption ideas: scored rewrites, copied for pasting into Buffer.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const ideas = page.getByRole("region", { name: "Caption ideas" });
  await expect(ideas.getByRole("heading", { name: "Ends with a question" })).toBeVisible();
  await expect(ideas.getByText("+4% impressions")).toBeVisible();
  await expect(ideas.getByText("Asks a question")).toBeVisible();
  await shot(page, "caption-ideas");
  await ideas.getByRole("button", { name: "Copy caption" }).click();
  await expect(page.getByText("Caption copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "Autumn knitwear drops Friday. Which colour are you after? #autumn",
  );
  // Pre-publish check at the top, with its settings (drop alert only: no sync is queued).
  const check = page.getByRole("region", { name: "Pre-publish check" });
  await check.getByRole("button", { name: "Configure" }).click();
  const settings = page.getByRole("dialog", { name: "Pre-publish check" });
  await settings.getByText("30%").click();
  await shot(page, "recheck-settings");
  await settings.getByRole("button", { name: "Save check" }).click();
  await expect(settings).toBeHidden();
  const [prefsNow] = await db
    .select()
    .from(schema.userPreferences)
    .where(eq(schema.userPreferences.userId, user?.id ?? ""));
  expect(prefsNow?.recheckDropAlertPct).toBe(30);
  await shot(page, "post-recommendations");

  // History: the timeline. A reload keeps the tab from the URL.
  await tabs.getByRole("tab", { name: "History" }).click();
  await page.reload();
  await expect(page.getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Timeline" })).toContainText("Created in Buffer");
  await tabs.getByRole("tab", { name: "Overview" }).click();
  await expect(page).not.toHaveURL(/tab=/);
  await shot(page, "post");
  await expect(page).toHaveTitle("Autumn knitwear drops Friday #autumn · forecast");
  await expect(page.getByRole("heading", { name: "Pre-publish check" })).toBeVisible();

  // Alerts: create one on the scheduled post, keywords ranked by keyboard drag.
  await page.goto(`/posts/${postId}`);
  await page.getByRole("button", { name: "Create alert" }).click();
  const alertDialog = page.getByRole("dialog", { name: "Create alert" });
  const suggested = alertDialog.getByRole("region", { name: "Suggested keywords" });
  await suggested
    .getByRole("button", { name: /^autumn/ })
    .first()
    .click();
  await suggested
    .getByRole("button", { name: /^knitwear/ })
    .first()
    .click();
  await alertDialog.getByLabel("Add a keyword").fill("cosy season");
  await alertDialog.getByRole("button", { name: "Add", exact: true }).click();
  const ranked = alertDialog.getByRole("list", { name: "Your keywords, most important first" });
  await expect(ranked.getByRole("listitem")).toHaveCount(3);
  // Move "cosy season" to the top with the keyboard (Space, ↑ ↑, Space).
  await ranked.getByRole("button", { name: "Drag “cosy season” to reorder" }).focus();
  for (const key of ["Space", "ArrowUp", "ArrowUp", "Space"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(150); // dnd-kit measures between moves
  }
  await expect(ranked.getByRole("listitem").first()).toContainText("cosy season");
  // And "knitwear" up one with its button.
  await ranked.getByRole("button", { name: "Move “knitwear” up" }).click();
  await expect(ranked.getByRole("listitem").nth(1)).toContainText("knitwear");
  await shot(page, "alert-keywords");
  await alertDialog.getByRole("button", { name: "Next" }).click();
  await alertDialog.getByText("1 h", { exact: true }).click();
  await alertDialog.getByRole("button", { name: "Next" }).click();
  await alertDialog.getByLabel("Threshold", { exact: true }).fill("65");
  await shot(page, "alert-triggers");
  const created = page.waitForResponse(
    (r) => /\/api\/posts\/[^/]+\/alert$/.test(r.url()) && r.request().method() === "POST",
  );
  await alertDialog.getByRole("button", { name: "Create alert" }).click();
  expect((await created).status()).toBe(201);
  await expect(page.getByText("Alert created")).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/tab=alerts/);
  const alertCard = page.getByRole("region", { name: "Alert" });
  await expect(alertCard.getByText("Watching")).toBeVisible();
  await expect(alertCard).toContainText("When the score reaches 65");
  await expect(page.getByRole("region", { name: "Keywords" })).toContainText("cosy season");
  await expect(page.getByRole("region", { name: "Activity" })).toContainText("Alert created");
  // The card on Posts says so, and the filter finds it.
  await page.goto("/posts");
  const alertedCard = page.getByRole("listitem").filter({ hasText: "Autumn knitwear drops" });
  await expect(alertedCard.getByText(/^Watching/)).toBeVisible();
  await page.getByRole("button", { name: "With alerts" }).click();
  await expect(page).toHaveURL(/alerts=true/);
  await expect(page.getByRole("list", { name: "Posts" }).getByRole("listitem")).toHaveCount(1);
  await shot(page, "posts-alerts");
  // The alert's history, with checks and a fired trigger as the workers would write them.
  const [alertRow] = await db.select().from(schema.alerts).where(eq(schema.alerts.postId, postId));
  const alertId = alertRow?.id ?? "";
  const kw = (keyword: string, rank: number, score: number) => ({
    keyword,
    rank,
    score,
    country: "GB",
    trend:
      rank === 1
        ? { term: "cosy season", source: "google_rss", country: "GB", volume: 20000, fit: 0.9 }
        : null,
    signals: { trend: score, search: null, news: 40 },
    raw: { trend: 0.8, search: null, news: 1 },
    momentum: rank === 1 ? ("rising" as const) : null,
  });
  const checkAt = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000);
  await db.insert(schema.alertChecks).values(
    [41, 58, 72, 78].map((score, i) => ({
      alertId,
      checkedAt: checkAt(180 - i * 60),
      score,
      breakdown: {
        keywords: [kw("cosy season", 1, score), kw("knitwear", 2, 35), kw("autumn", 3, 20)],
        sensitiveReason: null,
      },
      sourcesUsed: ["google", "news"],
    })),
  );
  await db
    .update(schema.alerts)
    .set({ lastScore: 78, lastCheckedAt: checkAt(0) })
    .where(eq(schema.alerts.id, alertId));
  const [trigger] = await db
    .select()
    .from(schema.alertTriggers)
    .where(eq(schema.alertTriggers.alertId, alertId));
  await db
    .update(schema.alertTriggers)
    .set({ lastFiredAt: checkAt(1), armed: false })
    .where(eq(schema.alertTriggers.alertId, alertId));
  await db.insert(schema.alertEvents).values([
    {
      alertId,
      userId: user?.id ?? "",
      kind: "fired",
      data: { score: 72, threshold: 65, direction: "rising" },
      triggerId: trigger?.id ?? null,
      at: checkAt(1),
    },
    {
      alertId,
      userId: user?.id ?? "",
      kind: "notified",
      data: { action: "email", status: "email sent" },
      at: checkAt(1),
    },
  ]);
  await db.insert(schema.notifications).values({
    userId: user?.id ?? "",
    alertId,
    channel: "in_app",
    title: "“cosy season” is trending in United Kingdom",
    body: "Alert score 78 of 99. Consider posting it now.",
    link: `/posts/${postId}?tab=alerts`,
    deliveryStatus: "delivered",
  });
  await page.goto(`/posts/${postId}?tab=alerts`);
  await expect(page.getByRole("region", { name: "Alert" })).toContainText("78");
  await expect(page.getByRole("region", { name: "Keywords" })).toContainText(
    "Closest trend: “cosy season”",
  );
  const activity = page.getByRole("region", { name: "Activity" });
  await expect(activity).toContainText("Trigger fired: score 72 reached 65");
  await activity.getByText("Notifications", { exact: true }).click();
  await expect(activity).toContainText("Email me: email sent");
  await expect(activity).not.toContainText("Trigger fired");
  await shot(page, "alert-history");
  // The bell: one unread, opened and read.
  const bell = page.getByRole("button", { name: "Notifications, 1 unread" });
  await bell.click();
  await expect(page.getByRole("menuitem", { name: /cosy season” is trending/ })).toBeVisible();
  await shot(page, "notifications");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
  // Every alert on one page.
  // Channels: the tour post went to Instagram, Facebook, X and TikTok. The
  // split takes X's trend lift out; Facebook is still waiting for a forecast.
  await page.goto(`/posts/${tourPostId}?tab=channels`);
  await expect(page.getByRole("heading", { name: "Channel performance" })).toBeVisible();
  await expect(page.getByText("This post is going to 4 channels.", { exact: false })).toBeVisible();
  await expect(page.getByText("X trends add +50%", { exact: false })).toBeVisible();
  await expect(page.getByText("One channel is still waiting for a forecast.")).toBeVisible();
  await page.waitForTimeout(1600); // the doughnut draws in
  await shot(page, "post-channels");
  await page.getByLabel(/Leave out the lift from X trends/).uncheck();
  await page.waitForTimeout(1600);
  await shot(page, "post-channels-raw");

  // The Buffer API key notice: it links to the key card, and "Not now" sticks.
  await page.goto("/posts");
  const keyNotice = page.getByRole("complementary", { name: "Buffer API key" });
  await expect(keyNotice).toContainText("See how your posts actually did");
  await shot(page, "buffer-key-notice");
  await keyNotice.getByRole("link", { name: "Add your API key" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations#api-key$/);
  await expect(page.getByRole("heading", { name: "Buffer API key" })).toBeVisible();
  await expect(page.getByLabel(/Personal API key/)).toBeFocused();
  await shot(page, "buffer-key-card");
  await page.goto("/posts");
  await keyNotice.getByRole("button", { name: "Not now" }).click();
  await expect(keyNotice).toBeHidden();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Posts", level: 1 })).toBeVisible();
  await expect(keyNotice).toBeHidden();

  await page.goto("/alerts");
  await expect(page.getByRole("list", { name: "Alerts" })).toContainText(
    "Autumn knitwear drops Friday",
  );
  await expect(page.getByRole("list", { name: "Alerts" }).getByText(/^Fired/)).toBeVisible();
  // Notification settings.
  await page.goto("/settings");
  const notifySettings = page.getByRole("region", { name: "Notifications" });
  await notifySettings.getByRole("checkbox", { name: "Email me when an alert fires" }).click();
  await expect(page.getByText("Notification settings saved")).toBeVisible();

  // Trends: grouped by source, with Compare.
  const at = new Date();
  const [xTrend] = await db
    .insert(schema.trends)
    .values({
      source: "x",
      country: "GB",
      term: "#CosySeason",
      normalizedTerm: E2E_X_TERM,
      approxTraffic: 12000,
      startedAt: at,
      firstSeenAt: at,
      lastSeenAt: at,
      expiresAt: new Date(at.getTime() + 3 * 3_600_000),
    })
    .returning();
  const [gTrend] = await db
    .select()
    .from(schema.trends)
    .where(eq(schema.trends.normalizedTerm, E2E_TERM));
  // A finished comparison, as the ML worker writes it (no ML worker runs here).
  await db.insert(schema.trendComparisons).values({
    postId,
    userId: user?.id ?? "",
    contentHash: "e2e",
    trendIds: [gTrend?.id ?? "", xTrend?.id ?? ""],
    targetMetric: "impressions",
    base: { p10: 1600, p50: 3200, p90: 6400 },
    combined: {
      p10: 1790,
      p50: 3580,
      p90: 7170,
      lift: 0.12,
      fit: 0.9,
      sensitive: false,
      sensitiveReason: null,
    },
    trends: [
      {
        trendId: gTrend?.id ?? "",
        term: "autumn knitwear",
        source: "google_rss",
        country: "GB",
        approxTraffic: 5000,
        similarity: 0.8,
        fit: 0.9,
        matched: true,
        lift: 0.12,
        p50: 3580,
      },
      {
        trendId: xTrend?.id ?? "",
        term: "#CosySeason",
        source: "x",
        country: "GB",
        approxTraffic: 12000,
        similarity: 0.3,
        fit: 0.25,
        matched: false,
        lift: 0,
        p50: 3200,
      },
    ],
    basis: "typical",
    llmMode: "offline",
  });
  // A post with one very long word, which must not stretch the Compare post list.
  const [longPost] = await db
    .insert(schema.posts)
    .values({
      userId: user?.id ?? "",
      channelId: seeded?.channelId ?? "",
      bufferPostId: "p_e2e_long",
      organizationId: "org_e2e",
      status: "draft",
      service: "instagram",
      text: `Long ${"knitwearknitwearknitwear".repeat(12)} ${"and more words ".repeat(30)}`,
      contentHash: "e2e-long",
      bufferCreatedAt: new Date(),
      bufferUpdatedAt: new Date(),
    })
    .returning();
  await db.insert(schema.forecasts).values({
    postId: longPost?.id ?? "",
    userId: user?.id ?? "",
    contentHash: "e2e-long",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "service-prior",
    targetMetric: "impressions",
    days: Array.from({ length: 8 }, (_, day) => ({ day, p10: 100, p50: 200, p90: 400 })),
    drivers: [],
    explanation: "",
    topics: [],
    llmMode: "offline",
  });
  await page.goto("/trends?country=GB");
  const google = page.getByRole("region", { name: "Google Trends" });
  const x = page.getByRole("region", { name: "X", exact: true });
  await expect(google.getByText("autumn knitwear")).toBeVisible();
  await expect(x.getByText("#CosySeason")).toBeVisible();
  await expect(x.getByText("12K+ posts")).toBeVisible();
  // Filter to one source.
  const sourceFilter = page.getByRole("group", { name: "Source" });
  await sourceFilter.getByText(/^X \(\d+\)$/).click();
  await expect(page).toHaveURL(/source=x/);
  await expect(google).toBeHidden();
  await expect(x).toBeVisible();
  await sourceFilter.getByText(/^All/).click();
  await expect(google).toBeVisible();
  // Pick a trend from each source, then compare them with a post.
  await google.getByRole("button", { name: "Add “autumn knitwear” to Compare" }).click();
  await x.getByRole("button", { name: "Add “#CosySeason” to Compare" }).click();
  await expect(
    x.getByRole("button", { name: "Remove “#CosySeason” from Compare" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("2 of 5 trends picked")).toBeVisible();
  await shot(page, "trends-sources");
  await page.getByRole("button", { name: "Compare with a post" }).click();
  await expect(page).toHaveURL(/view=compare/);
  // Coming with picked trends, the flow has begun: a Trends pill, a Post pill and Compare.
  const flow = page.getByRole("region", { name: "New comparison" });
  const trendsPill = flow.getByRole("button", { name: /^Trends/ });
  await expect(trendsPill).toContainText("autumn knitwear +1");
  const compareButton = flow.getByRole("button", { name: "Compare", exact: true });
  await expect(compareButton).toBeDisabled();
  // Past comparisons, as a table; a row opens its breakdown.
  const comparisons = page.getByRole("table", { name: "Comparisons" });
  await expect(comparisons.getByRole("columnheader", { name: "Vs its forecast" })).toBeVisible();
  const row = comparisons.getByRole("button", { name: "autumn knitwear, #CosySeason" });
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(comparisons.getByText("Matches, 90% fit")).toBeVisible();
  await expect(comparisons.getByText("No real match, 25% fit")).toBeVisible();
  await expect(comparisons.getByText("+12%").first()).toBeVisible();
  // The Post pill: choose a post. A very long one stays inside the panel.
  const postPill = flow.getByRole("button", { name: /^Post/ });
  await postPill.click();
  await expect(postPill).toHaveAttribute("aria-expanded", "true");
  const chooser = page.getByRole("group", { name: "Post to compare" });
  await expect(chooser.getByText(/^Long knitwear/)).toBeVisible();
  const fits = await chooser.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll("label")].every(
      (n) => n.getBoundingClientRect().right <= box.right + 0.5,
    );
  });
  expect(fits).toBe(true);
  await shot(page, "compare-post");
  await chooser.getByText("Autumn knitwear drops Friday #autumn").click();
  await expect(postPill).toContainText("Autumn knitwear drops Friday");
  await expect(page).toHaveURL(new RegExp(`post=${postId}`));
  // The Trends pill: change the picks.
  await trendsPill.click();
  const trendChooser = page.getByRole("list", { name: "Picked trends" });
  await trendChooser.getByRole("checkbox", { name: /#CosySeason/ }).click();
  await expect(page).toHaveURL(new RegExp(`pick=${gTrend?.id}(&|$)`));
  await page.getByRole("button", { name: "Done" }).click();
  await expect(trendsPill).toContainText("autumn knitwear");
  await shot(page, "compare");
  // Compare, inline: queued, and shown as a pending row.
  const queuedRequest = page.waitForResponse(
    (r) => r.url().endsWith("/api/comparisons") && r.request().method() === "POST",
  );
  await compareButton.click();
  expect((await queuedRequest).status()).toBe(202);
  await expect(comparisons.getByText("Scoring the post against them…")).toBeVisible();
  // Cancel clears the flow; Begin comparison starts it again at the trends.
  await flow.getByRole("button", { name: "Cancel" }).click();
  await expect(page).not.toHaveURL(/pick=|post=/);
  await flow.getByRole("button", { name: "Begin comparison" }).click();
  await expect(trendsPill).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(trendsPill).toHaveAttribute("aria-expanded", "false");

  // Not found: an unknown page, and a post that isn't this user's.
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: "This page doesn't exist" })).toBeVisible();
  await page.goto("/posts/00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("heading", { name: "This post isn't in Forecast" })).toBeVisible();
  await shot(page, "post-404");
  // Forecast accuracy, from the Posts page.
  await page.goto("/posts");
  await page.getByRole("link", { name: "Forecast accuracy" }).click();
  await expect(page).toHaveURL(/\/accuracy$/);
  await expect(page.getByRole("heading", { name: "Forecast accuracy" })).toBeVisible();
  await expect(page.getByText(/No results to compare yet|Posts compared/).first()).toBeVisible();
  await shot(page, "accuracy");
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Target countries" })).toBeVisible();
  // Benchmarks are opt-in: off until switched on.
  const shareResults = page.getByRole("checkbox", {
    name: /Include my results in anonymised benchmarks/,
  });
  await expect(shareResults).not.toBeChecked();
  // Checked once the server confirms.
  await shareResults.click();
  await expect(page.getByText("You're sharing anonymised results")).toBeVisible();
  await expect(shareResults).toBeChecked();
  await shot(page, "settings");
  // Integrations: Buffer (and Instagram or YouTube, once set up), on its own tab.
  await expect(page.getByRole("region", { name: "Your audience" })).toHaveCount(0);
  await page.getByRole("link", { name: "Integrations" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations$/);
  await expect(page).toHaveTitle("Integrations · forecast");
  await expect(page.getByRole("region", { name: "Buffer", exact: true })).toContainText(
    "read-only access",
  );
  // The old address still works.
  await page.goto("/connect");
  await expect(page).toHaveURL(/\/settings\/integrations$/);
  await db.delete(schema.benchmarks).where(eq(schema.benchmarks.service, "instagram"));
  await page.goto("/exports");
  await expect(page).toHaveTitle("Exports · forecast");
  // The date fields open a themed calendar; picking a day updates the download links.
  const csv = page.getByRole("link", { name: "Download CSV" });
  const initialFrom = new URL((await csv.getAttribute("href")) ?? "", "https://x").searchParams.get(
    "from",
  );
  await page.getByLabel("From").click();
  const calendar = page.locator(".surge-datepicker");
  await expect(calendar).toBeVisible();
  await shot(page, "exports-calendar");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await shot(page, "exports-calendar-dark");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await calendar.getByRole("button", { name: "Previous month" }).click();
  await calendar
    .locator(".react-datepicker__day--001:not(.react-datepicker__day--outside-month)")
    .click();
  await expect(calendar).toBeHidden();
  // The calendar opened on the current "From" month; the day picked is the 1st of the one before.
  const [y, m] = (initialFrom ?? "").split("-").map(Number);
  const prev = new Date(y ?? 0, (m ?? 1) - 2, 1);
  const firstDay = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-01`;
  await expect(csv).toHaveAttribute("href", new RegExp(`from=${firstDay}&`));
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download CSV" }).click();
  const file = await (await download).path();
  const { readFile } = await import("node:fs/promises");
  expect(await readFile(file, "utf8")).toContain("Autumn knitwear drops Friday #autumn");

  // Sign out ends the session.
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login/);

  // Deleting the account: confirm by typing the phrase, then everything's gone.
  await page.getByRole("button", { name: "Sign in with Buffer" }).click();
  await expect(page).toHaveURL(/\/posts/);
  await page.goto("/settings");
  const danger = page.getByRole("region", { name: "Delete account" });
  await danger.getByRole("button", { name: "Delete account" }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete your Forecast account?" });
  const submit = deleteDialog.getByRole("button", { name: "Delete account" });
  await expect(submit).toBeDisabled();
  await deleteDialog.getByLabel(/to confirm/).fill("delete my account");
  await shot(page, "delete-account");
  await submit.click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("Your account was deleted")).toBeVisible();
  expect(await db.select().from(schema.user).where(eq(schema.user.email, EMAIL))).toEqual([]);
});
