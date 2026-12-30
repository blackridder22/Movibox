import { useSyncExternalStore } from "react";
import type { Page } from "./types";
type Params = Record<string, string | number>;
/** The address of a page, for a link. */
export function hashFor(page: Page, detail?: string, params?: Params) {
  const query = params
    ? new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]))
    : null;
  return `#/${page}${detail ? `/${encodeURIComponent(detail)}` : ""}${query?.size ? `?${query}` : ""}`;
}
export function navigate(page: Page, detail?: string, params?: Params) {
  window.location.hash = hashFor(page, detail, params);
}
// Swaps the title in the current route without a history entry, so Back skips the old address.
export function replaceDetail(page: Page, detail: string) {
  const params = Object.fromEntries(new URLSearchParams(window.location.hash.split("?")[1] ?? ""));
  window.location.replace(hashFor(page, detail, params));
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
