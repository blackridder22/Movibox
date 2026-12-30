import { useSyncExternalStore } from "react";
import { handheld } from "./device";
import { createTrail, placeOf } from "./trail";
import type { Page } from "./types";
type Params = Record<string, string | number>;

const browser = typeof window !== "undefined";
const trail = createTrail(
  browser ? window.location.hash : "",
  (browser && window.history.state?.moviboxPlace) || 0,
);
// Every history entry carries its place in the trail. That is how a step back or forward is told
// from a new page when the address changes.
function stamp(place: number) {
  window.history.replaceState({ ...window.history.state, moviboxPlace: place }, "");
}
function swap(address: string) {
  window.location.replace(address);
  stamp(trail.swap(address));
}
if (browser) {
  stamp(trail.place());
  window.addEventListener("hashchange", () => {
    const place = window.history.state?.moviboxPlace;
    if (typeof place === "number") trail.move(place, window.location.hash);
    // A link in the page went somewhere new without passing through navigate().
    else stamp(trail.add(window.location.hash));
  });
}
/** The address of a page, for a link. */
export function hashFor(page: Page, detail?: string, params?: Params) {
  const query = params
    ? new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]))
    : null;
  return `#/${page}${detail ? `/${encodeURIComponent(detail)}` : ""}${query?.size ? `?${query}` : ""}`;
}
export function navigate(page: Page, detail?: string, params?: Params) {
  const target = hashFor(page, detail, params);
  const current = window.location.hash;
  if (target === current) return;
  // The empty start address already shows Discover, so going there is not a new page.
  if (!current && target === "#/discover") return swap(target);
  window.location.hash = target;
  stamp(trail.add(target));
}
// Swaps the title in the current route without a history entry, so Back skips the old address.
export function replaceDetail(page: Page, detail: string) {
  const params = Object.fromEntries(new URLSearchParams(window.location.hash.split("?")[1] ?? ""));
  swap(hashFor(page, detail, params));
}
/** True on a phone when one step back shows this page. */
export function cameFrom(page: Page, detail?: string) {
  const before = trail.previous();
  return handheld && before !== undefined && placeOf(before) === placeOf(hashFor(page, detail));
}
/**
 * For a control that closes a page and shows the one it was opened from. On a phone it steps
 * back when that is where the person came from, so that the Back button does not reopen what
 * they just closed. Otherwise it goes there as a new page, as such a control always did.
 */
export function leaveTo(page: Page, detail?: string, params?: Params) {
  if (cameFrom(page, detail)) window.history.back();
  else navigate(page, detail, params);
}
/** The same for a link: it is followed as written unless a step back shows its page. */
export function stepBackFor(event: { preventDefault(): void }, page: Page, detail?: string) {
  if (!cameFrom(page, detail)) return;
  event.preventDefault();
  window.history.back();
}
/** Whether a step back stays inside MoviBox. */
export function canStepBack() {
  return trail.place() > 0;
}
const subscribe = (callback: () => void) => {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
};
export function useRoute() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const [path] = hash.replace(/^#\/?/, "").split("?");
  const [raw, detail] = path.split("/");
  const page: Page = (
    ["discover", "downloads", "history", "monitoring", "library", "settings", "setup"] as string[]
  ).includes(raw ?? "")
    ? (raw as Page)
    : "discover";
  return { page, detail: detail ? decodeURIComponent(detail) : undefined };
}
export function routeParam(name: string) {
  return new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(name);
}
