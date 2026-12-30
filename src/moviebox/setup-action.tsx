import type { ReactNode } from "react";
import { useTitleKeys } from "./title-download";
import { Button } from "./ui";

/** The step's main button, which Enter also runs while nothing else on screen claims the key. */
export function EnterAction({
  children,
  busy = false,
  paused = false,
  onAction,
}: {
  children: ReactNode;
  busy?: boolean;
  /** Turns the Enter shortcut off, for example behind a dialog. */
  paused?: boolean;
  onAction: () => void;
}) {
  const enter = () => {
    // A menu choice made with Enter reaches here too, so the step's own heading or nothing must
    // hold the focus.
    const focused = document.activeElement;
    const idle = !focused || focused === document.body || focused.matches(".launch-body > h2");
    if (idle && !document.querySelector("[role=dialog]")) onAction();
  };
  useTitleKeys(busy || paused ? {} : { Enter: enter });
  return (
    <Button variant="primary" className="button-lg" busy={busy} onClick={onAction}>
      {children}
      <kbd className="key-ink">Enter</kbd>
    </Button>
  );
}
