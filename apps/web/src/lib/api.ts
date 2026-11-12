import { accuracyResponse } from "@surge/shared/accuracy";
import {
  type AlertInput,
  alertChecksResponse,
  alertEventsResponse,
  alertResponse,
  alertSuggestionsResponse,
  alertsResponse,
  notificationsResponse,
} from "@surge/shared/alerts";
import { type AudiencePlatform, integrationsResponse } from "@surge/shared/audience";
import { benchmarkResponse } from "@surge/shared/benchmarks";
import { bufferKeyStatus } from "@surge/shared/buffer-key";
import {
  captionsRequestStatus,
  captionsResponse,
  createCaptionsResponse,
} from "@surge/shared/captions";
import { channelBreakdown } from "@surge/shared/channels";
import {
  type CreateComparisonRequest,
  comparisonRequestStatus,
  comparisonResponse,
  comparisonsResponse,
  createComparisonResponse,
} from "@surge/shared/compare";
import type { CountryCode } from "@surge/shared/countries";
import {
  countryAnalysisRequestStatus,
  countryViewResponse,
  createCountryAnalysisResponse,
} from "@surge/shared/country-analysis";
import {
  type CreateForecastRequest,
  createForecastResponse,
  forecastRequestStatus,
  postForecastResponse,
} from "@surge/shared/forecasts";
import {
  channelsResponse,
  type PostsQuery,
  postDetail,
  postsResponse,
  syncStatusResponse,
} from "@surge/shared/posts";
import {
  type NoticeId,
  type NotificationSettings,
  type PreferencesUpdate,
  preferencesResponse,
  type RecheckSettings,
  type TourId,
} from "@surge/shared/preferences";
import { trendsLookupResponse, trendsResponse } from "@surge/shared/trends";
import type { z } from "zod";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** GET a same-origin /api path (the Worker forwards it with cookies) and validate the body. */
async function getJson<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
  const res = await fetch(path, {
    credentials: "include",
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new ApiError(res.status, `GET ${path} → ${res.status}`);
  return schema.parse(await res.json());
}

async function putJson<T extends z.ZodType>(
  path: string,
  body: unknown,
  schema: T,
): Promise<z.infer<T>> {
  const res = await fetch(path, {
    method: "PUT",
    credentials: "include",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new ApiError(res.status, `PUT ${path} → ${res.status}`);
  return schema.parse(await res.json());
}

/** POST JSON and validate the JSON reply. */
async function postJson<T extends z.ZodType>(
  path: string,
  body: unknown,
  schema: T,
): Promise<z.infer<T>> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new ApiError(res.status, `POST ${path} → ${res.status}`);
  return schema.parse(await res.json());
}

/** POST (optionally JSON); resolves on 2xx, throws ApiError otherwise. */
async function post(path: string, body?: unknown): Promise<void> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new ApiError(res.status, `POST ${path} → ${res.status}`);
}

export const api = {
  /** "Sync now": queue a read of the user's Buffer posts. */
  syncNow: () => post("/api/sync"),
  /** Re-make a post's default forecast. */
  refreshForecast: (postId: string) =>
    post(`/api/posts/${encodeURIComponent(postId)}/forecast/refresh`),
  /** Ask for a forecast with a timeline and sources; it's made in the background. */
  createForecast: (postId: string, body: CreateForecastRequest) =>
    postJson(`/api/posts/${encodeURIComponent(postId)}/forecasts`, body, createForecastResponse),
  forecastRequest: (postId: string, jobId: string) =>
    getJson(
      `/api/posts/${encodeURIComponent(postId)}/forecasts/requests/${encodeURIComponent(jobId)}`,
      forecastRequestStatus,
    ),
  /** The post's latest caption ideas (null before any were asked for). */
  captions: (postId: string) =>
    getJson(`/api/posts/${encodeURIComponent(postId)}/captions`, captionsResponse),
  /** Ask for caption ideas; they're written and scored in the background. */
  createCaptions: (postId: string) =>
    postJson(`/api/posts/${encodeURIComponent(postId)}/captions`, {}, createCaptionsResponse),
  captionsRequest: (postId: string, jobId: string) =>
    getJson(
      `/api/posts/${encodeURIComponent(postId)}/captions/requests/${encodeURIComponent(jobId)}`,
      captionsRequestStatus,
    ),
  /** One country for a post: trend fit, local time, public facts and the latest analysis. */
  countryView: (postId: string, country: string) =>
    getJson(
      `/api/posts/${encodeURIComponent(postId)}/countries/${encodeURIComponent(country)}`,
      countryViewResponse,
    ),
  /** Ask for a country analysis; it's written in the background. */
  createCountryAnalysis: (postId: string, country: string) =>
    postJson(
      `/api/posts/${encodeURIComponent(postId)}/countries/${encodeURIComponent(country)}`,
      {},
      createCountryAnalysisResponse,
    ),
  countryAnalysisRequest: (postId: string, country: string, jobId: string) =>
    getJson(
      `/api/posts/${encodeURIComponent(postId)}/countries/${encodeURIComponent(country)}/requests/${encodeURIComponent(jobId)}`,
      countryAnalysisRequestStatus,
    ),
  saveRecheck: (body: RecheckSettings) =>
    putJson("/api/preferences/recheck", body, preferencesResponse),
  preferences: () => getJson("/api/preferences", preferencesResponse),
  /** A tour finished or dismissed: don't start it again. */
  markTourSeen: (tour: TourId) => putJson("/api/preferences/tours", { tour }, preferencesResponse),
  dismissNotice: (notice: NoticeId) =>
    putJson("/api/preferences/notices", { notice }, preferencesResponse),
  // ── Buffer API key (post results) ──
  bufferKey: () => getJson("/api/integrations/buffer-key", bufferKeyStatus),
  /** Save a personal key; Buffer's reason when it's turned down is the error message. */
  saveBufferKey: async (key: string) => {
    const res = await fetch("/api/integrations/buffer-key", {
      method: "PUT",
      credentials: "include",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const message =
        body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error
          : "Couldn't save the key. Try again.";
      throw new ApiError(res.status, message);
    }
    return bufferKeyStatus.parse(body);
  },
  removeBufferKey: async () => {
    const res = await fetch("/api/integrations/buffer-key", {
      method: "DELETE",
      credentials: "include",
      headers: { accept: "application/json" },
    });
    if (!res.ok)
      throw new ApiError(res.status, `DELETE /api/integrations/buffer-key → ${res.status}`);
    return bufferKeyStatus.parse(await res.json());
  },
  /** "Take the tour": forget finished tours. */
  async resetTours() {
    const res = await fetch("/api/preferences/tours", {
      method: "DELETE",
      credentials: "include",
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new ApiError(res.status, `DELETE /api/preferences/tours → ${res.status}`);
    return preferencesResponse.parse(await res.json());
  },
  /** Instagram and YouTube audience connections: which are offered and which are connected. */
  integrations: () => getJson("/api/integrations", integrationsResponse),
  /** Full-page navigation: the platform's consent screen, then back to /settings. */
  integrationConnectUrl: (platform: AudiencePlatform) =>
    `/api/integrations/${encodeURIComponent(platform)}/connect`,
  async disconnectIntegration(platform: AudiencePlatform) {
    const res = await fetch(`/api/integrations/${encodeURIComponent(platform)}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!res.ok)
      throw new ApiError(res.status, `DELETE /api/integrations/${platform} → ${res.status}`);
  },
  /** Delete the signed-in user's account and everything Forecast holds for them. */
  async deleteAccount(confirm: string) {
    const res = await fetch("/api/account", {
      method: "DELETE",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm }),
    });
    if (!res.ok) throw new ApiError(res.status, `DELETE /api/account → ${res.status}`);
  },
  /** How similar posts did (anonymised), and whether this user shares their results. */
  benchmark: (postId: string) =>
    getJson(`/api/posts/${encodeURIComponent(postId)}/benchmark`, benchmarkResponse),
  saveNotifications: (body: NotificationSettings) =>
    putJson("/api/preferences/notifications", body, preferencesResponse),
  saveBenchmarks: (share: boolean) =>
    putJson("/api/preferences/benchmarks", { share }, preferencesResponse),
  savePreferences: (body: PreferencesUpdate) =>
    putJson("/api/preferences", body, preferencesResponse),
  posts(query: PostsQuery = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v));
    return getJson(`/api/posts${qs.size ? `?${qs}` : ""}`, postsResponse);
  },
  post: (id: string) => getJson(`/api/posts/${encodeURIComponent(id)}`, postDetail),
  postForecast: (id: string) =>
    getJson(`/api/posts/${encodeURIComponent(id)}/forecast`, postForecastResponse),
  postChannels: (id: string) =>
    getJson(`/api/posts/${encodeURIComponent(id)}/channels`, channelBreakdown),
  channels: () => getJson("/api/channels", channelsResponse),
  accuracy: () => getJson("/api/accuracy", accuracyResponse),
  // ── Alerts ──
  alertSuggestions: (postId: string) =>
    getJson(`/api/posts/${encodeURIComponent(postId)}/alert-suggestions`, alertSuggestionsResponse),
  postAlert: (postId: string) =>
    getJson(`/api/posts/${encodeURIComponent(postId)}/alert`, alertResponse),
  createAlert: (postId: string, body: AlertInput) =>
    postJson(`/api/posts/${encodeURIComponent(postId)}/alert`, body, alertResponse),
  async updateAlert(id: string, body: AlertInput) {
    return putJson(`/api/alerts/${encodeURIComponent(id)}`, body, alertResponse);
  },
  pauseAlert: (id: string) =>
    postJson(`/api/alerts/${encodeURIComponent(id)}/pause`, {}, alertResponse),
  resumeAlert: (id: string) =>
    postJson(`/api/alerts/${encodeURIComponent(id)}/resume`, {}, alertResponse),
  async deleteAlert(id: string) {
    const res = await fetch(`/api/alerts/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!res.ok) throw new ApiError(res.status, `DELETE /api/alerts/${id} → ${res.status}`);
  },
  alerts: () => getJson("/api/alerts", alertsResponse),
  alertChecks: (id: string) =>
    getJson(`/api/alerts/${encodeURIComponent(id)}/checks`, alertChecksResponse),
  alertEvents: (id: string, kind = "all", cursor?: string) =>
    getJson(
      `/api/alerts/${encodeURIComponent(id)}/events?kind=${kind}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      alertEventsResponse,
    ),
  notifications: () => getJson("/api/notifications", notificationsResponse),
  readNotifications: (ids?: string[]) => post("/api/notifications/read", ids ? { ids } : {}),
  syncStatus: () => getJson("/api/sync-status", syncStatusResponse),
  trends: (country: CountryCode) =>
    getJson(`/api/trends?country=${encodeURIComponent(country)}`, trendsResponse),
  /** Trends by id (any country, live or not): the ones picked for Compare. */
  trendsLookup: (ids: readonly string[]) =>
    getJson(
      `/api/trends/lookup?ids=${ids.map(encodeURIComponent).join(",")}`,
      trendsLookupResponse,
    ),
  comparisons: () => getJson("/api/comparisons", comparisonsResponse),
  comparison: (id: string) =>
    getJson(`/api/comparisons/${encodeURIComponent(id)}`, comparisonResponse),
  createComparison: (body: CreateComparisonRequest) =>
    postJson("/api/comparisons", body, createComparisonResponse),
  comparisonRequest: (jobId: string) =>
    getJson(`/api/comparisons/requests/${encodeURIComponent(jobId)}`, comparisonRequestStatus),
};
