import { Compass, Download, History, Library, Monitor } from "./icons";
import type { Preferences } from "./types";

/** The main destinations, in the order the sidebar and the phone dock list them. */
export const navigation = [
  { page: "discover", label: "Discover", icon: Compass },
  { page: "downloads", label: "Downloads", icon: Download },
  { page: "monitoring", label: "Monitoring", icon: Monitor },
  { page: "library", label: "Library", icon: Library },
  { page: "history", label: "History", icon: History },
] as const;

export const providerName = (preferences: Pick<Preferences, "defaultProvider">) =>
  preferences.defaultProvider === "realdebrid" ? "Real-Debrid" : "TorBox";
