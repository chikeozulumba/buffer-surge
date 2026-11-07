import type { TourId } from "@surge/shared/preferences";
import { type Config, type DriveStep, driver } from "driver.js";
import { useEffect } from "react";
import "driver.js/dist/driver.css";
import "./Tour.css";
import { api } from "@/lib/api";
import { getPreferences, setCachedPreferences } from "@/lib/preferences";

/** Fired by "Take the tour" in the account menu: replays the tour for the current page. */
export const REPLAY_TOUR_EVENT = "forecast:replay-tour";

type Step = {
  element: string;
  title: string;
  description: string;
  side?: "top" | "bottom" | "left" | "right";
};

/**
 * The onboarding tours. Each step points at an element by selector; steps
 * whose element isn't on the page (no posts yet, a phone layout, a sent
 * post) are left out rather than shown floating.
 */
export const TOURS: Record<TourId, Step[]> = {
  posts: [
    {
      element: '[data-tour="post-list"]',
      title: "Your Buffer posts",
      description:
        "Drafts, scheduled and sent posts from every channel you've connected, each with a 7-day forecast. Forecast only reads Buffer; it never changes a post.",
      side: "right",
    },
    {
      element: '[data-tour="post-list"] [aria-label^="Forecast:"]',
      title: "The forecast range",
      description:
        "The bar is the likely reach over the first 7 days: the dot is the most likely total, the band is the range it should land in about 8 times out of 10.",
      side: "bottom",
    },
    {
      element: '[data-tour="summary"]',
      title: "The selected post",
      description:
        "Its forecast, the channels it goes out on, and how well it fits what's trending in your countries right now.",
      side: "left",
    },
    {
      element: '[data-tour="filters"]',
      title: "Filter and sync",
      description:
        "Narrow the list by status or channel. Forecast syncs with Buffer on its own; Sync now pulls your latest changes straight away.",
      side: "bottom",
    },
    {
      element: '[data-tour="nav"]',
      title: "Trends and exports",
      description:
        "Trends shows what people are searching for in your countries. Exports gives you your forecasts and results as CSV or PDF.",
      side: "bottom",
    },
    {
      element: '[data-tour="account"]',
      title: "Settings and this tour",
      description:
        "Change your countries, the pre-publish check and the theme here. Take the tour again from this menu any time.",
      side: "bottom",
    },
  ],
  post: [
    {
      element: '[data-tour="growth"]',
      title: "At a glance",
      description:
        "The 7-day forecast, how it has moved since the first one, and the closest search trend to this post.",
      side: "bottom",
    },
    {
      element: 'section[aria-label="Forecasts"]',
      title: "Forecasts",
      description:
        "The likely range day by day, what it's based on and, once the post is out, how it actually did. Make your own forecast for a different timeline here.",
      side: "right",
    },
    {
      element: '[aria-label="Recommendation"]',
      title: "What would help most",
      description:
        "Moving the post to a better time, or changing its content: whichever the forecast says gains more. Both open Buffer, since Forecast can't edit posts.",
      side: "bottom",
    },
    {
      element: 'section[aria-label="Caption ideas"]',
      title: "Caption ideas",
      description:
        "Rewrites of this caption, each forecast against the one you have. Copy the one you like into Buffer.",
      side: "top",
    },
    {
      element: '[data-tour="prepublish"]',
      title: "Pre-publish check",
      description:
        "Shortly before a scheduled post goes out, Forecast checks it again against live trends and flags anything that changed.",
      side: "bottom",
    },
    {
      element: 'aside[aria-label="Overview"]',
      title: "Everything else",
      description:
        "The post itself, what drives its forecast, the best times to post and where it's trending.",
      side: "left",
    },
  ],
};

/** A tour needs at least this many steps on the page to be worth starting. */
const MIN_STEPS = 2;

/**
 * The first match that's actually laid out: some parts render twice, once per
 * layout (the list's forecast bar for narrow and wide screens), with one hidden.
 */
function firstVisible(selector: string): Element | null {
  for (const el of document.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

export function availableSteps(
  tour: TourId,
  find: (selector: string) => Element | null = firstVisible,
): (Step & { target: Element })[] {
  return TOURS[tour].flatMap((s) => {
    const target = find(s.element);
    return target ? [{ ...s, target }] : [];
  });
}

async function markSeen(tour: TourId) {
  try {
    setCachedPreferences(await api.markTourSeen(tour));
  } catch {
    // Not saved: the tour shows again next visit, which is the safe failure.
  }
}

function start(tour: TourId) {
  const steps = availableSteps(tour);
  if (steps.length < MIN_STEPS) return false;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const config: Config = {
    steps: steps.map(
      (s): DriveStep => ({
        element: s.target,
        popover: {
          title: s.title,
          description: s.description,
          side: s.side ?? "bottom",
          align: "start",
        },
      }),
    ),
    animate: !reduce,
    smoothScroll: !reduce,
    showProgress: true,
    progressText: "{{current}} of {{total}}",
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Done",
    popoverClass: "forecast-tour",
    overlayColor: "rgb(15 23 42)",
    overlayOpacity: 0.55,
    stagePadding: 6,
    stageRadius: 14,
    allowKeyboardControl: true,
  };
  driver(config).drive();
  // Seen once it has started: shown once per user, however it ends (finished,
  // skipped, closed mid-animation or the page left). "Take the tour" replays it.
  void markSeen(tour);
  return true;
}

/**
 * Starts `tour` once per user, when the page has rendered (`ready`), and
 * again whenever "Take the tour" is chosen.
 */
export function useTour(tour: TourId, ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const prefs = await getPreferences();
        if (!cancelled && !prefs.toursSeen.includes(tour)) start(tour);
      } catch {}
    }, 700);
    const replay = () => start(tour);
    window.addEventListener(REPLAY_TOUR_EVENT, replay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener(REPLAY_TOUR_EVENT, replay);
    };
  }, [tour, ready]);
}

/** "Take the tour": forget finished tours, then replay the one for this page. */
export async function replayTours() {
  try {
    setCachedPreferences(await api.resetTours());
  } catch {}
  window.dispatchEvent(new Event(REPLAY_TOUR_EVENT));
}
