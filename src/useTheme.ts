import { useCallback, useState } from "react";
import { EVA_THEMES, type EvaTheme } from "./components/evangelion/theme";

const KEY = "evaboard.theme";

function initial(): EvaTheme {
  try {
    const saved = window.localStorage.getItem(KEY);
    if (EVA_THEMES.some((t) => t.id === saved)) return saved as EvaTheme;
  } catch {
    // storage blocked: fall back to the default
  }
  return "original";
}

/** The EVA-UI design style (Original, Modern, Mono), remembered in this browser. */
export function useTheme() {
  const [theme, setThemeState] = useState<EvaTheme>(initial);
  const setTheme = useCallback((t: EvaTheme) => {
    setThemeState(t);
    try {
      window.localStorage.setItem(KEY, t);
    } catch {
      // not remembered, still applied
    }
  }, []);
  return { theme, setTheme };
}
