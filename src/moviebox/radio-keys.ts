import type { KeyboardEvent } from "react";

/** Arrow keys move the focus between the radios of a list. They do not choose one. */
export function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]"));
  const next =
    rows[
      rows.indexOf(document.activeElement as HTMLButtonElement) +
        (event.key === "ArrowDown" ? 1 : -1)
    ];
  if (!next) return;
  event.preventDefault();
  next.focus();
}
