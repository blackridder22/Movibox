import { plainFailure, type SourceOrigin } from "./source-rows.ts";

type Addon = { id: string; name: string; enabled: boolean; capabilities?: string[] };
type Indexer = { id: string; name: string; enabled: boolean };

/** What one add-on can do for the app, from the resources it says it offers. */
export function addonRole(addon: Addon): {
  /** True when it answers with releases to download. Undefined until MoviBox has asked it. */
  downloads?: boolean;
  label: string;
} {
  const offers = addon.capabilities;
  if (!offers) return { label: "Not checked yet" };
  const downloads = offers.includes("stream");
  const browse = offers.includes("catalog") || offers.includes("meta");
  const subtitles = offers.includes("subtitles");
  const parts = [
    downloads && "Finds downloads",
    browse && "Titles and episode details",
    subtitles && "Subtitles",
  ].filter(Boolean);
  return {
    downloads,
    label: downloads
      ? parts.join(" · ")
      : `${parts.join(" · ") || "Nothing MoviBox uses"} · does not find downloads`,
  };
}

/**
 * Whether a search for releases has anywhere to look. A debrid account downloads but does not
 * search: `"none"` means the user has added no add-on that finds downloads and no indexer,
 * `"unchecked"` that an add-on is enabled which MoviBox has not asked yet.
 */
export function sourceSetup(
  preferences: { addons: Addon[] },
  indexers: Indexer[] = [],
): "ready" | "unchecked" | "none" {
  const enabled = preferences.addons.filter((addon) => addon.enabled);
  if (
    indexers.some((indexer) => indexer.enabled) ||
    enabled.some((addon) => addonRole(addon).downloads)
  )
    return "ready";
  return enabled.some((addon) => !addon.capabilities) ? "unchecked" : "none";
}

/** True when at least one enabled add-on or indexer can be searched for releases. */
export const hasDownloadSource = (preferences: { addons: Addon[] }, indexers: Indexer[] = []) =>
  sourceSetup(preferences, indexers) === "ready";

/** The names of what a search would ask, for a one-line summary. */
export function downloadSources(preferences: { addons: Addon[] }, indexers: Indexer[] = []) {
  return [
    ...preferences.addons
      .filter((addon) => addon.enabled && addonRole(addon).downloads)
      .map((addon) => addon.name),
    ...indexers.filter((indexer) => indexer.enabled).map((indexer) => indexer.name),
  ];
}

// The preview's add-ons were never asked what they offer, so it states it for them.
export const previewAddons = <T extends Addon>(addons: T[]): T[] =>
  addons.map((addon) =>
    addon.capabilities
      ? addon
      : { ...addon, capabilities: addon.id === "cinemeta" ? ["catalog", "meta"] : ["stream"] },
  );

export type SourceHealth = SourceOrigin & {
  lastSearchAt: number | null;
  lastOkAt: number | null;
  lastError: string | null;
  received: number;
  accepted: number;
  failures: number;
};

export function timeAgo(at: number, now = Date.now()) {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / (60 * 24));
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** How an origin did the last time it was searched: "Last search 2 min ago · 34 results". */
export function healthLine(
  health: SourceHealth | undefined,
  now = Date.now(),
): { tone: "ok" | "failed" | "idle"; text: string } {
  if (!health?.lastSearchAt) return { tone: "idle", text: "Not searched yet" };
  if (health.failures > 0) {
    const reason = health.lastError ? plainFailure(health.lastError) : "";
    const times =
      health.failures === 1 ? "Last search failed" : `Failed ${health.failures} times in a row`;
    return { tone: "failed", text: reason ? `${times}: ${reason}` : times };
  }
  const results = `${health.received.toLocaleString("en-US")} result${health.received === 1 ? "" : "s"}`;
  return {
    tone: "ok",
    text: `Last search ${timeAgo(health.lastSearchAt, now)} · ${results}${
      health.received ? `, ${health.accepted.toLocaleString("en-US")} usable` : ""
    }`,
  };
}

/**
 * Where an add-on's link is kept, for the line under its name in Settings. A link with the
 * user's own key in it belongs in the system keychain; `problem` says what to do when it is not
 * readable there.
 */
export function linkNote(link?: string): { place: string; hint: string; problem?: string } {
  if (link === "kept")
    return {
      place: "link kept in the system keychain",
      hint: "This link has your own configuration in it, so MoviBox keeps it in the system keychain and not in its settings file.",
    };
  if (link === "settings")
    return {
      place: "link kept in MoviBox settings",
      hint: "The system keychain did not accept this link, so it stays in MoviBox's settings file. Anyone who can read that file can read the link.",
    };
  if (link === "missing")
    return {
      place: "link not readable",
      hint: "",
      problem:
        "MoviBox could not read this add-on's link from the system keychain, so it is not searched. Choose Replace link and paste it again.",
    };
  return { place: "", hint: "" };
}

/**
 * The address an add-on link is fetched from, or why it cannot be used. Mirrors the check the
 * desktop app makes, so the preview and the form give the same answer before anything is sent.
 */
export function addonLink(raw: string): { url: string } | { error: string } {
  const text = raw.trim().replace(/^stremio:\/\//i, "https://");
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { error: "Paste the add-on's full link. It ends in manifest.json." };
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    return { error: "Paste the add-on's full link. It ends in manifest.json." };
  if (!parsed.pathname.endsWith("/manifest.json"))
    return { error: "This link does not end in manifest.json. Copy the add-on's install link." };
  return { url: parsed.toString() };
}
