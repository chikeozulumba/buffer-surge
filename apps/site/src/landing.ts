// Landing page motion: the hero typewriter, the scroll-told feature charts
// (GSAP ScrollTrigger picks the step, Motion draws the chart), the hero
// example's countries, and the channel previews that slide past on scroll.
// Everything reads fine without it: with reduced motion the charts show
// drawn and the previews scroll sideways by hand.
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { animate, inView, stagger } from "motion";

gsap.registerPlugin(ScrollTrigger);

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  root.querySelector<T & Element>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<T & Element>(sel));

/* ---------- Hero: typed captions ---------- */

const CAPTIONS = [
  "before it goes out.",
  "before the trend peaks.",
  "before you spend the budget.",
  "in every country you post to.",
];

function typewriter() {
  const el = $("[data-typed]");
  if (!el) return;
  if (reduced) {
    el.textContent = CAPTIONS[0] ?? "";
    return;
  }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let i = 0;
  const run = async () => {
    for (;;) {
      const text = CAPTIONS[i % CAPTIONS.length] ?? "";
      for (let n = 1; n <= text.length; n++) {
        el.textContent = text.slice(0, n);
        await sleep(48 + Math.random() * 40);
      }
      await sleep(2200);
      for (let n = text.length; n >= 0; n--) {
        el.textContent = text.slice(0, n);
        await sleep(22);
      }
      await sleep(260);
      i++;
    }
  };
  void run();
}

/* ---------- Hero: the example post, read per country ---------- */

type Example = {
  likely: string;
  upto: string;
  band: [number, number];
  dot: number;
  fit: string;
  time: string;
  tip: string;
};
const EXAMPLES: Record<string, Example> = {
  GB: {
    likely: "3.2K",
    upto: "6.4K",
    band: [18, 82],
    dot: 50,
    fit: "60% with “autumn knitwear”",
    time: "Friday 10:00, a busy hour",
    tip: "Strong match here. Keep the time.",
  },
  NG: {
    likely: "2.1K",
    upto: "4.0K",
    band: [12, 64],
    dot: 34,
    fit: "22%, no matching trend",
    time: "Friday 11:00, daytime there",
    tip: "18% of your followers are here. A local hashtag would help most.",
  },
  US: {
    likely: "1.4K",
    upto: "3.1K",
    band: [8, 52],
    dot: 24,
    fit: "48% with “fall sweaters”",
    time: "Friday 05:00 in New York",
    tip: "Most followers here are asleep. 13:00 London time reaches them at 8:00.",
  },
  DE: {
    likely: "1.9K",
    upto: "3.6K",
    band: [10, 58],
    dot: 30,
    fit: "41% with “Herbstmode”",
    time: "Friday 11:00, a busy hour",
    tip: "Fair match. A German caption would reach further.",
  },
};

function heroExample() {
  const field = (name: string) => $(`[data-field="${name}"]`);
  const show = (code: string) => {
    const e = EXAMPLES[code];
    if (!e) return;
    for (const k of ["likely", "upto", "fit", "time", "tip"] as const) {
      const f = field(k);
      if (f) f.textContent = e[k];
    }
    const band = field("band");
    const dot = field("dot");
    if (band) {
      band.style.left = `${e.band[0]}%`;
      band.style.width = `${e.band[1] - e.band[0]}%`;
    }
    if (dot) dot.style.left = `${e.dot}%`;
    for (const chip of $$(".chip"))
      chip.setAttribute("aria-pressed", String(chip.dataset.country === code));
  };
  for (const chip of $$(".chip"))
    chip.addEventListener("click", () => show(chip.dataset.country ?? "GB"));
  show("GB");
}

/* ---------- Features: one chart per question ---------- */

/** Draw a chart's parts: lines trace, bars grow, dots and labels pop in. */
function drawChart(chart: Element) {
  if (reduced) return;
  const lines = $$<SVGPathElement>("[data-draw]", chart);
  for (const p of lines) {
    const len = p.getTotalLength();
    p.style.strokeDasharray = `${len}`;
    animate(p, { strokeDashoffset: [len, 0] }, { duration: 1.1, ease: [0.2, 0.8, 0.2, 1] });
  }
  const bars = $$("[data-grow]", chart);
  if (bars.length)
    animate(
      bars,
      { scaleX: [0, 1] },
      { duration: 0.8, delay: stagger(0.08), ease: [0.2, 0.8, 0.2, 1] },
    );
  const cols = $$("[data-rise]", chart);
  if (cols.length)
    animate(
      cols,
      { scaleY: [0, 1] },
      { duration: 0.7, delay: stagger(0.04), ease: [0.2, 0.8, 0.2, 1] },
    );
  const pops = $$("[data-pop]", chart);
  if (pops.length)
    animate(
      pops,
      { opacity: [0, 1], scale: [0.6, 1] },
      { duration: 0.4, delay: stagger(0.1, { startDelay: 0.6 }) },
    );
  const fades = $$("[data-fade]", chart);
  if (fades.length) animate(fades, { opacity: [0, 1] }, { duration: 0.6, delay: 0.3 });
}

/** Put a chart's parts in their pre-draw state, so nothing flashes in full. */
function prime(chart: Element) {
  for (const p of $$<SVGPathElement>("[data-draw]", chart)) {
    const len = p.getTotalLength();
    p.style.strokeDasharray = `${len}`;
    p.style.strokeDashoffset = `${len}`;
  }
  for (const el of $$("[data-grow]", chart)) el.style.transform = "scaleX(0)";
  for (const el of $$("[data-rise]", chart)) el.style.transform = "scaleY(0)";
  for (const el of $$("[data-pop], [data-fade]", chart)) el.style.opacity = "0";
}

function features() {
  const cards = $$("[data-fcard]");
  if (!cards.length) return;
  // Motion draws each card's chart the first time it's mostly in view;
  // until then its parts wait in their start state.
  for (const card of cards) {
    const art0 = $("[data-chart]", card);
    if (art0 && !reduced) prime(art0);
    const art = $("[data-chart]", card);
    if (art) inView(card, () => drawChart(art), { amount: 0.45 });
  }
  if (reduced) return;
  // GSAP: cards settle in as they reach the viewport, and each chart drifts
  // a little against its card while the page scrolls.
  for (const card of cards) {
    gsap.from(card, {
      y: 48,
      opacity: 0,
      duration: 0.8,
      ease: "power3.out",
      scrollTrigger: { trigger: card, start: "top 88%", once: true },
    });
    const art = $("[data-chart]", card);
    if (art)
      gsap.fromTo(
        art,
        { y: 24 },
        {
          y: -24,
          ease: "none",
          scrollTrigger: { trigger: card, start: "top bottom", end: "bottom top", scrub: true },
        },
      );
  }
}

/* ---------- Channels: previews slide past and get their forecast ---------- */

function channels() {
  const section = $("[data-channels]");
  const track = $("[data-track]");
  if (!section || !track) return;
  const cards = $$("[data-card]", track);

  const countUp = (card: HTMLElement) => {
    const out = $("[data-count]", card);
    if (!out || out.dataset.done) return;
    out.dataset.done = "1";
    const target = Number(out.dataset.count);
    const fmt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}K` : String(Math.round(v)));
    if (reduced) {
      out.textContent = fmt(target);
      return;
    }
    animate(0, target, {
      duration: 1,
      ease: [0.2, 0.8, 0.2, 1],
      onUpdate: (v) => (out.textContent = fmt(v)),
    });
    const badge = $("[data-badge]", card);
    if (badge) animate(badge, { opacity: [0, 1], y: [10, 0] }, { duration: 0.45 });
  };

  const mm = gsap.matchMedia();
  mm.add("(min-width: 768px) and (prefers-reduced-motion: no-preference)", () => {
    section.classList.add("is-pinned");
    const distance = () => Math.max(0, track.scrollWidth - document.documentElement.clientWidth);
    const tween = gsap.to(track, {
      x: () => -distance(),
      ease: "none",
      scrollTrigger: {
        trigger: section,
        start: "top top",
        end: () => `+=${distance()}`,
        pin: true,
        scrub: 0.6,
        invalidateOnRefresh: true,
      },
    });
    for (const card of cards) {
      gsap.fromTo(
        card,
        { rotate: 4, y: 30, opacity: 0.5 },
        {
          rotate: 0,
          y: 0,
          opacity: 1,
          ease: "power2.out",
          scrollTrigger: {
            trigger: card,
            containerAnimation: tween,
            start: "left 95%",
            end: "left 55%",
            scrub: true,
            onEnter: () => countUp(card),
          },
        },
      );
    }
    return () => section.classList.remove("is-pinned");
  });
  mm.add("(max-width: 767px), (prefers-reduced-motion: reduce)", () => {
    for (const card of cards) inView(card, () => countUp(card), { amount: 0.5 });
  });
}

/* ---------- Sources strip: logos settle in once ---------- */

function sources() {
  if (reduced) return;
  inView(
    "[data-logos]",
    (el) => {
      animate(
        $$("li", el),
        { opacity: [0, 1], y: [8, 0] },
        { duration: 0.4, delay: stagger(0.05) },
      );
    },
    { amount: 0.6 },
  );
}

typewriter();
heroExample();
features();
channels();
sources();
