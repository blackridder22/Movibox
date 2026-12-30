// Android's Back button. While MoviBox listens for it, Android itself does nothing, so the three
// things Back can mean are all decided here.

/** What is open over a page: dialogs, sheets, search, notifications and menus. */
const layers = [
  "[role=dialog][data-open]",
  "[role=alertdialog][data-open]",
  "[role=menu][data-open]",
  ".choice-menu[data-open]",
].join();

/**
 * Closes what was opened last, the way it already closes: Escape for a layer, otherwise the
 * button a screen marks as its own way back (Done while rows are picked, Back in the first
 * setup). False when nothing is open.
 */
export function closeTopmost(page: Pick<Document, "querySelectorAll">): boolean {
  // Layers are added to the end of the page as they open, so the last one is on top.
  const layer = [...page.querySelectorAll<HTMLElement>(layers)].at(-1);
  if (layer) {
    // Sent to the layer and not to the focused field, which keeps Escape for itself.
    layer.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    return true;
  }
  const done = [...page.querySelectorAll<HTMLElement>("[data-back-closes]")].at(-1);
  done?.click();
  return !!done;
}

/**
 * Listens for the Back button. `canStepBack` says whether a step back stays inside MoviBox, and
 * `leave` puts MoviBox in the background without stopping it.
 */
export function followBackButton(canStepBack: () => boolean, leave: () => Promise<unknown>) {
  void import("@tauri-apps/api/app")
    .then(({ onBackButtonPress }) =>
      onBackButtonPress(() => {
        if (closeTopmost(document)) return;
        // The web view's own answer leaves out pages that were opened without a touch.
        if (canStepBack()) window.history.back();
        else void leave().catch(() => {});
      }),
    )
    // Without the listener, Android goes back through the pages on its own.
    .catch(() => {});
}
