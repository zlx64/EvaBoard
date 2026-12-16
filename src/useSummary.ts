import { useEffect, useRef, useState } from "react";
import type { Summary } from "./types";

/** Polls /api/summary. Keeps the last good payload on screen when a poll fails. */
export function useSummary(intervalMs = 5000) {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/summary", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as Summary;
        if (alive) {
          setData(json);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      } finally {
        // pause while the tab is hidden; resume on focus
        if (alive && !document.hidden) timer.current = window.setTimeout(tick, intervalMs);
      }
    };
    const onVisible = () => {
      if (!document.hidden) {
        window.clearTimeout(timer.current);
        void tick();
      }
    };
    void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs]);

  return { data, error };
}
