import { useSyncExternalStore } from "react";

/**
 * The loading screen in index.html: one screen from the first paint until the first data is in
 * and the page has been drawn behind it. The app reports each step here and takes the screen
 * away with finishBoot(); until then the page's power-on animations wait (html[data-booting]),
 * so they play when the page is first seen.
 */
type Step = "ui" | "link" | "render";
type State = "wait" | "ok" | "fail";

const loader = () => document.getElementById("eb-loader");
let booted = !loader();
const subs = new Set<() => void>();

export function bootStep(step: Step, state: State, text: string) {
  const l = loader();
  const row = l?.querySelector<HTMLElement>(`[data-step="${step}"]`);
  if (!l || !row) return;
  row.dataset.state = state;
  row.querySelector("b")!.textContent = text;
  l.style.setProperty("--p", String(l.querySelectorAll('[data-state="ok"]').length / 3));
}

export function finishBoot() {
  if (booted) return;
  booted = true;
  document.documentElement.removeAttribute("data-booting");
  const l = loader();
  if (l) {
    l.classList.add("out");
    const remove = () => l.remove();
    l.addEventListener("transitionend", remove, { once: true });
    window.setTimeout(remove, 800);
  }
  for (const f of subs) f();
}

/** false while the loading screen is up. */
export function useBooted() {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => booted,
    () => true,
  );
}

/** The /api/summary request index.html started before the app loaded, once. */
export function takeFirstSummary(): Promise<Response> | undefined {
  const w = window as unknown as { __ebFirst?: Promise<Response> };
  const p = w.__ebFirst;
  w.__ebFirst = undefined;
  return p;
}
