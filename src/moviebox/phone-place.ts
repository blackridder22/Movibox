import { useEffect, useState } from "react";
import { backend, native } from "./backend";
import { os } from "./device";
import type { VideoPlace } from "./phone-labels";

/**
 * Asks where videos go, and again each time MoviBox comes back on screen: the switch that
 * decides it is in Android's settings, outside MoviBox.
 */
export function useVideoPlace() {
  const [place, setPlace] = useState<VideoPlace>();
  useEffect(() => {
    if (!native || os !== "android") return;
    let current = true;
    const ask = () => {
      if (document.hidden) return;
      void backend<VideoPlace>("storage.place")
        .then((answer) => current && setPlace(answer))
        .catch(() => {});
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", ask);
    };
  }, []);
  return place;
}
