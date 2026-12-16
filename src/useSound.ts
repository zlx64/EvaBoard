import { useCallback, useEffect, useState } from "react";
import { playSfx, setSfxEnabled } from "./components/evangelion/sfx";

const KEY = "evaboard.sound";

function initial(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

/** EVA-UI sound cues: off by default, switched in the menu bar and remembered in this browser. */
export function useSound() {
  const [sound, setSoundState] = useState(initial);
  useEffect(() => setSfxEnabled(sound), [sound]);
  const setSound = useCallback((on: boolean) => {
    setSfxEnabled(on);
    setSoundState(on);
    // the switch itself is the first sound, so it also unlocks audio in the browser
    if (on) playSfx("confirm");
    try {
      window.localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      // not remembered, still applied
    }
  }, []);
  return { sound, setSound };
}
