import { useLayoutEffect, useRef, useSyncExternalStore, type TouchEvent } from "react";

// The desktop window is never narrower than 960 px, so only phones and small tablets match.
// The phone stylesheets repeat this condition; keep them the same.
const query = "(max-width: 959.98px)";

const subscribe = (listener: () => void) => {
  const media = matchMedia(query);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
};

/** True while the window is narrow enough for the phone layout. */
export const usePhone = () => useSyncExternalStore(subscribe, () => matchMedia(query).matches);

const offsets = new Map<string, number>();

/** Puts a page back where it was left. The phone replaces a list with the title opened from it. */
export function useKeptScroll(scroller: HTMLElement | null, key: string) {
  useLayoutEffect(() => {
    if (!scroller) return;
    scroller.scrollTo({ top: offsets.get(key) ?? 0, behavior: "instant" });
    const keep = () => offsets.set(key, scroller.scrollTop);
    scroller.addEventListener("scroll", keep, { passive: true });
    return () => scroller.removeEventListener("scroll", keep);
  }, [key, scroller]);
}

/** Touch handlers that report a sideways swipe: 1 for the next item, -1 for the previous one. */
export function useSwipe(onStep: (step: 1 | -1) => void) {
  const start = useRef<{ x: number; y: number }>(undefined);
  return {
    onTouchStart: (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      start.current = touch && { x: touch.clientX, y: touch.clientY };
    },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current;
      const touch = event.changedTouches[0];
      start.current = undefined;
      if (!from || !touch) return;
      const x = touch.clientX - from.x;
      const y = touch.clientY - from.y;
      if (Math.abs(x) > 48 && Math.abs(x) > Math.abs(y) * 1.5) onStep(x < 0 ? 1 : -1);
    },
  };
}

/**
 * Keeps the field being typed in visible inside a sheet. The phone's keyboard makes the window
 * shorter, which can leave the field below the part of the sheet that is still shown.
 */
export function keepFieldInView() {
  window.addEventListener("resize", () => {
    const field = document.activeElement;
    if (field?.matches("input, textarea") && field.closest("[role=dialog]"))
      field.scrollIntoView({ block: "center" });
  });
}
