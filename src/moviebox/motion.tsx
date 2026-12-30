import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { AnimatePresence, type Transition } from "motion/react";
import { useSlice } from "./store";
import "./motion.css";

const MotionContext = createContext({ instant: true, reduced: false });

export function MotionProvider({ children }: { children: ReactNode }) {
  const preferences = useSlice("preferences");
  const [input, setInput] = useState("keyboard");
  const [systemReduced, setSystemReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setSystemReduced(media.matches);
    const pointer = () => {
      document.documentElement.dataset.motionInput = "pointer";
      setInput("pointer");
    };
    const keyboard = () => {
      document.documentElement.dataset.motionInput = "keyboard";
      setInput("keyboard");
    };
    document.documentElement.dataset.motionInput = "keyboard";
    media.addEventListener("change", update);
    window.addEventListener("pointerdown", pointer, true);
    window.addEventListener("keydown", keyboard, true);
    return () => {
      media.removeEventListener("change", update);
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("keydown", keyboard, true);
      delete document.documentElement.dataset.motionInput;
    };
  }, []);
  const value = useMemo(
    () => ({
      instant: input === "keyboard",
      reduced: systemReduced || preferences.motion === "Reduce",
    }),
    [input, systemReduced, preferences.motion],
  );
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

export const useMotionPolicy = () => useContext(MotionContext);

// CSS owns the timing and curve tokens used by both CSS and Motion.
export function useMotionTransition(
  kind: "fast" | "popup" | "surface" = "surface",
  moving = false,
): Transition {
  const { instant, reduced } = useMotionPolicy();
  const css = getComputedStyle(document.documentElement);
  const duration = parseFloat(css.getPropertyValue(`--motion-${reduced ? "fast" : kind}`)) || 0;
  const curve = css
    .getPropertyValue(moving ? "--ease-in-out" : "--ease-out")
    .match(/[\d.]+/g)
    ?.map(Number);
  return {
    duration: instant ? 0 : duration / 1000,
    ease: curve?.length === 4 ? (curve as [number, number, number, number]) : "linear",
  };
}

export function Presence({ children }: { children: ReactNode }) {
  return (
    <AnimatePresence initial={false} propagate>
      {children}
    </AnimatePresence>
  );
}

export function usePageMotion(ref: RefObject<HTMLElement | null>, page: string, detail = "") {
  const { instant, reduced } = useMotionPolicy();
  const previous = useRef({ page, detail });
  const animations = useRef<Animation[]>([]);
  const fadedTarget = useRef<HTMLElement | null>(null);
  useEffect(() => () => animations.current.forEach((animation) => animation.cancel()), []);
  useLayoutEffect(() => {
    const pageChanged = previous.current.page !== page;
    const changed = pageChanged || previous.current.detail !== detail;
    previous.current = { page, detail };
    const cancel = () => {
      animations.current.forEach((animation) => animation.cancel());
      animations.current = [];
    };
    if (instant) {
      cancel();
      return;
    }
    const main = ref.current;
    if (!changed || !main) return;
    const css = getComputedStyle(document.documentElement);
    const easing = css.getPropertyValue("--ease-out").trim();
    if (pageChanged && !reduced) {
      const stage = main.querySelector<HTMLElement>(".page");
      if (!stage) return;
      cancel();
      fadedTarget.current = null;
      const duration = parseFloat(css.getPropertyValue("--motion-slow"));
      // Blocks that carry .enter already rise on mount; animating them here would run twice.
      animations.current = Array.from(stage.children)
        .filter((block) => !block.matches(".enter") && !block.querySelector(".enter"))
        .map((block, index) =>
          block.animate(
            [
              { opacity: 0, transform: "translateY(8px)" },
              { opacity: 1, transform: "none" },
            ],
            { duration, delay: Math.min(index, 5) * 40, easing, fill: "backwards" },
          ),
        );
      return;
    }
    if (main.querySelector(".drawer")) return;
    const target =
      main.querySelector<HTMLElement>(".settings-content") ??
      main.querySelector<HTMLElement>(".page");
    if (!target) return;
    const running =
      fadedTarget.current === target && animations.current[0]?.playState === "running";
    const opacity = running ? getComputedStyle(target).opacity : "0.35";
    cancel();
    fadedTarget.current = target;
    animations.current = [
      target.animate([{ opacity }, { opacity: 1 }], {
        duration: parseFloat(css.getPropertyValue("--motion-fast")),
        easing,
      }),
    ];
  }, [ref, page, detail, instant, reduced]);
}
