import { useSyncExternalStore } from "react";

/**
 * The loading screen (#eb-loader in index.html). It is plain HTML, so it shows on the first paint,
 * and it stays until the page behind it has fully settled. It comes back over the content on every
 * page change: it closes over the old page, the new page is drawn behind it, and it opens when that
 * page is ready. While it is up, the page's power-on animations wait (html[data-booting]) and so do
 * the number sweeps (useCovered), so they play as the page is uncovered.
 */
type Step = "ui" | "link" | "render";
type State = "wait" | "ok" | "fail";

export interface Curtain {
  /** the screen is up (or closing over the page) */
  covered: boolean;
  /** the page key the screen is waiting for; null at start-up, when any page will do */
  forKey: string | null;
}

const loader = () => document.getElementById("eb-loader");
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const original = () => loader()?.getAttribute("data-theme") !== "modern" && loader()?.getAttribute("data-theme") !== "mono";

let curtain: Curtain = { covered: !!loader(), forKey: null };
/** a page change keeps the screen up at least this long once it is closed, so it reads, not flickers */
const MIN_PAGE_MS = 380;
let closedAt = 0;
const subs = new Set<() => void>();
const set = (next: Curtain) => {
  curtain = next;
  for (const f of subs) f();
};

export function bootStep(step: Step, state: State, text: string, label?: string) {
  const l = loader();
  const row = l?.querySelector<HTMLElement>(`[data-step="${step}"]`);
  if (!l || !row) return;
  row.dataset.state = state;
  row.querySelector("b")!.textContent = text;
  if (label) row.querySelector("span")!.textContent = label;
  l.style.setProperty("--p", String(l.querySelectorAll('[data-state="ok"]').length / 3));
}

/** Follow the design style the person picks, so the screen matches the page next time it shows. */
export function setLoaderTheme(theme: string) {
  loader()?.setAttribute("data-theme", theme);
}

/** The bottom of the bar that stays visible during a page change (the header, and the menu when it is on screen). */
function contentTop(): number {
  let top = 0;
  for (const sel of [".eb-top", ".eb-nav"]) {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    if (r && r.bottom > top && r.top < window.innerHeight / 2) top = r.bottom;
  }
  return Math.round(top);
}

/**
 * Bring the screen over the content for a page change, showing `pageLabel`. Resolves once it is
 * opaque, so the new page can be put behind it unseen; `instant` skips the closing (Back/Forward).
 */
export function cover(forKey: string, pageLabel: string, link: { ok: boolean; text: string }, instant = false): Promise<void> {
  const l = loader();
  if (!l) return Promise.resolve();
  const wasCovered = curtain.covered;
  set({ covered: true, forKey });
  document.documentElement.setAttribute("data-booting", "");
  bootStep("ui", "ok", pageLabel, "PAGE");
  bootStep("link", link.ok ? "ok" : "fail", link.text);
  bootStep("render", "wait", "STANDBY");
  if (wasCovered) return Promise.resolve();
  l.dataset.mode = "page";
  l.querySelector(".ebl-jp")!.textContent = "切替中";
  l.style.setProperty("--top", `${contentTop()}px`);
  l.classList.remove("out");
  closedAt = performance.now();
  if (instant || reduced()) {
    l.classList.add("instant");
    void l.offsetWidth;
    l.classList.remove("instant");
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      closedAt = performance.now();
      resolve();
    };
    l.addEventListener("transitionend", finish, { once: true });
    window.setTimeout(finish, original() ? 200 : 240);
  });
}

/** After the page under the screen scrolled: keep the header and menu uncovered. */
export function fitCover() {
  const l = loader();
  if (l && curtain.covered && l.dataset.mode === "page") l.style.setProperty("--top", `${contentTop()}px`);
}

/** Take the screen away: the page behind it is ready. */
export function uncover() {
  if (!curtain.covered) return;
  document.documentElement.removeAttribute("data-booting");
  loader()?.classList.add("out");
  set({ covered: false, forKey: null });
}

export function useCurtain(): Curtain {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => curtain,
    () => curtain,
  );
}

/** true while the screen is up. */
export const useCovered = () => useCurtain().covered;

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/**
 * Resolves when the page behind the screen has fully settled: it has been laid out and painted,
 * every file of the page (scripts, styles) and every font it uses has loaded, and, in Modern and
 * Mono, the post-processing layer has drawn its first frame (or given up). `onStep` reports what
 * it is waiting for. Each wait gives up after a while, so nothing keeps the screen up for good.
 */
export async function settled(alive: () => boolean, onStep: (text: string) => void): Promise<void> {
  await frame();
  await frame();
  if (document.readyState !== "complete") {
    onStep("LOADING FILES");
    await Promise.race([new Promise((r) => window.addEventListener("load", r, { once: true })), sleep(8000)]);
  }
  if (!alive()) return;
  onStep("LOADING FONTS");
  await Promise.race([document.fonts.ready, sleep(5000)]);
  // a canvas or chart that sizes itself from its first layout settles in the frames after mount
  await frame();
  await frame();
  if (!alive()) return;
  const start = performance.now();
  while (document.querySelector(".eu-post:not([data-ready])") && performance.now() - start < 5000) {
    if (!alive()) return;
    onStep("STARTING POST-FX");
    await frame();
  }
  await frame();
  // closedAt is 0 at start-up: no minimum there
  const left = closedAt ? MIN_PAGE_MS - (performance.now() - closedAt) : 0;
  if (left > 0 && alive()) await sleep(left);
}

/** The /api/summary request index.html started before the app loaded, once. */
export function takeFirstSummary(): Promise<Response> | undefined {
  const w = window as unknown as { __ebFirst?: Promise<Response> };
  const p = w.__ebFirst;
  w.__ebFirst = undefined;
  return p;
}
