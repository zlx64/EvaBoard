import { useEffect, useRef, useState } from "react";
import { useCovered } from "./boot";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A number that runs to its target instead of jumping: from 0 on mount (the
 * power-on sweep), then from the last value on every change. Ease-out cubic,
 * like the hex field's own curve. Off under prefers-reduced-motion. Holds at 0 while the
 * loading screen is up, so the sweep is seen.
 */
export function useSweep(target: number, ms = 1600): number {
  const [value, setValue] = useState(() => (reduced() ? target : 0));
  const from = useRef(value);
  const shown = useRef(value);
  const booted = !useCovered();
  useEffect(() => {
    if (!booted) return;
    if (reduced()) {
      shown.current = target;
      setValue(target);
      return;
    }
    from.current = shown.current;
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const v = from.current + (target - from.current) * (1 - (1 - t) ** 3);
      shown.current = v;
      setValue(v);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms, booted]);
  return value;
}
