import { platform } from "@tauri-apps/plugin-os";
import { native } from "./backend";

function system(): string {
  if (!native) return "browser-preview";
  try {
    return platform();
  } catch {
    return "unknown";
  }
}

/** The system MoviBox runs on, as Tauri names it ("macos", "android"), or "browser-preview". */
export const os = system();

/**
 * True in the Android or iOS app. A phone has no folders to choose or show, no Trash, no window
 * to keep open or close, no launch at sign-in and no in-app update, so what offers those is left
 * out there and the wording changes with it.
 */
export const handheld = os === "android" || os === "ios";

/** True where MoviBox draws its own title bar: in a desktop window, not on a phone or in the preview. */
export const windowed = native && !handheld;

/** Picks the wording for where MoviBox runs. */
export function worded(desktop: string, phone: string): string {
  return handheld ? phone : desktop;
}
