import { z } from "zod";
import { countryCode } from "./countries.ts";

/** Users pick between 1 and 5 target countries (any ISO 3166 country; trends are polled for each). */
export const MIN_TARGET_COUNTRIES = 1;
export const MAX_TARGET_COUNTRIES = 5;

export const targetCountries = z
  .array(countryCode)
  .min(MIN_TARGET_COUNTRIES, "Pick at least one country")
  .max(MAX_TARGET_COUNTRIES, `Pick at most ${MAX_TARGET_COUNTRIES} countries`)
  .refine((cs) => new Set(cs).size === cs.length, "Each country once");

/** How long before the due time the pre-publish check runs. */
export const RECHECK_LEADS_MIN = [15, 30, 60, 120, 240] as const;
/** The forecast drop (percent) the check flags. */
export const RECHECK_DROP_ALERTS_PCT = [10, 20, 30, 50] as const;

const oneOf = <T extends readonly number[]>(values: T) =>
  z
    .number()
    .int()
    .refine((v) => (values as readonly number[]).includes(v), `One of ${values.join(", ")}`);

export const recheckSettings = z.object({
  enabled: z.boolean(),
  leadMinutes: oneOf(RECHECK_LEADS_MIN),
  dropAlertPct: oneOf(RECHECK_DROP_ALERTS_PCT),
});
export type RecheckSettings = z.infer<typeof recheckSettings>;
export const DEFAULT_RECHECK: RecheckSettings = {
  enabled: true,
  leadMinutes: 30,
  dropAlertPct: 20,
};

/** Onboarding tours: one for the posts list, one for a post's page. */
export const TOURS = ["posts", "post"] as const;
export const tourId = z.enum(TOURS);
export type TourId = z.infer<typeof tourId>;
export const tourSeenUpdate = z.object({ tour: tourId });

/** Dismissible in-app notices. */
export const NOTICES = ["buffer-api-key"] as const;
export const noticeId = z.enum(NOTICES);
export type NoticeId = z.infer<typeof noticeId>;
export const noticeDismissal = z.object({ notice: noticeId });

/** Alert notifications: emails on or off, and quiet hours (local, 0–23; start > end spans midnight). */
export const notificationSettings = z.object({
  alertEmails: z.boolean(),
  quietStart: z.number().int().min(0).max(23),
  quietEnd: z.number().int().min(0).max(23),
});
export type NotificationSettings = z.infer<typeof notificationSettings>;
export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  alertEmails: true,
  quietStart: 22,
  quietEnd: 7,
};

export const preferencesResponse = z.object({
  /** Null until the user has picked them (the welcome step). */
  targetCountries: targetCountries.nullable(),
  recheck: recheckSettings,
  /** Tours finished or dismissed; the rest start on their page. */
  toursSeen: z.array(tourId),
  /** Notices the user has dismissed. */
  dismissedNotices: z.array(noticeId).default([]),
  /** Opted in to anonymised benchmarks (off by default). */
  shareBenchmarks: z.boolean(),
  notifications: notificationSettings.default(DEFAULT_NOTIFICATIONS),
});
export type PreferencesResponse = z.infer<typeof preferencesResponse>;

export const preferencesUpdate = z.object({ targetCountries });
export type PreferencesUpdate = z.infer<typeof preferencesUpdate>;
