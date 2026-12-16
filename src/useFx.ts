import { useCallback, useState } from "react";

const KEY = "evaboard.fx";

function initial(): boolean {
  // ?post=0 (as on the EVA-UI site) starts with it off for this visit
  const q = new URLSearchParams(window.location.search).get("post");
  if (q === "0" || q === "off") return false;
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

/**
 * EVA-UI post-processing: the WebGPU film grain, vignette and bloom in Modern and Mono,
 * and the CSS halation glow in Original. On by default; the FX switch and the P key
 * change it, and the choice is kept in this browser.
 */
export function useFx() {
  const [fx, setFxState] = useState(initial);
  const setFx = useCallback((on: boolean) => {
    setFxState(on);
    try {
      window.localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      // not remembered, still applied
    }
  }, []);
  return { fx, setFx };
}
