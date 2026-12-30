import type { ComponentType } from "react";
import {
  Archive,
  Bell,
  Calendar,
  HardDrive,
  Info,
  Keyboard,
  LayoutGrid,
  ListChecks,
  ListFilter,
  MessageSquare,
  Palette,
  Plug,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Subtitles,
  Tv,
} from "./icons";
import { handheld, worded } from "./device";

type Section = {
  name: string;
  icon: ComponentType<{ size?: number }>;
  /** The heading the phone's list of sections puts it under. */
  group: string;
  /** What the section holds, so a search for a setting finds the section it lives in. */
  holds: string;
};

const everySection: Section[] = [
  {
    name: "Providers",
    icon: Plug,
    group: "Accounts and sources",
    holds:
      "TorBox Real-Debrid account API key token connect default provider source preference cached",
  },
  {
    name: "Sources & add-ons",
    icon: ListFilter,
    group: "Accounts and sources",
    holds:
      "Stremio add-on addon manifest source timeout catalog order indexer Torznab Prowlarr Jackett",
  },
  {
    name: "Subtitles",
    icon: Subtitles,
    group: "Accounts and sources",
    holds: "OpenSubtitles captions preferred language exact match hash add-ons account",
  },
  {
    name: "Catalog",
    icon: LayoutGrid,
    group: "Accounts and sources",
    holds: "TMDB Discover catalog provider metadata language posters read access token",
  },
  {
    name: "Trakt",
    icon: ListChecks,
    group: "Accounts and sources",
    holds: "watched history sync import account client ID watchlist continue watching refresh",
  },
  {
    name: "Media server",
    icon: Tv,
    group: "Accounts and sources",
    holds: "Plex Jellyfin refresh library scan after download server address token API key connect",
  },
  {
    name: "Storage",
    icon: HardDrive,
    group: "Files and downloads",
    holds: worded(
      "library location movie folder series folder filename format free space disk clean up temporary files",
      "where videos are kept movie folder series folder filename format free space phone storage clean up temporary files",
    ),
  },
  {
    name: "Backup & restore",
    icon: Archive,
    group: "Files and downloads",
    holds: worded(
      "create a backup restore recovery copy export import",
      "create a backup restore save a copy export import",
    ),
  },
  {
    name: "Downloads",
    icon: SlidersHorizontal,
    group: "Files and downloads",
    holds:
      "preferred quality audio language maximum file size concurrent transfers slots speed limit bandwidth retries duplicate files",
  },
  {
    name: "Scheduling",
    icon: Calendar,
    group: "Files and downloads",
    holds: worded(
      "monitoring schedule download window start at sign-in keep running background missed checks",
      "monitoring schedule download window background missed checks",
    ),
  },
  {
    name: "Appearance",
    icon: Palette,
    group: "App",
    holds: worded(
      "theme dark light accent color density corner radius icon style translucent glass shadows cursor motion animation",
      "theme dark light accent color density corner radius icon style translucent glass shadows motion animation",
    ),
  },
  {
    name: "Shortcuts",
    icon: Keyboard,
    group: "App",
    holds: "keyboard hotkeys keys record shortcut",
  },
  {
    name: "Notifications",
    icon: Bell,
    group: "App",
    holds:
      "alerts system download ready finished failed monitor found nothing week titles sound quiet hours test bell",
  },
  {
    name: "Feedback",
    icon: MessageSquare,
    group: "About MoviBox",
    holds: "share your experience report a problem idea",
  },
  {
    name: "Updates",
    icon: RefreshCw,
    group: "About MoviBox",
    holds: worded(
      "app updates version check automatically install",
      "app updates version install package",
    ),
  },
  {
    name: "Privacy & legal",
    icon: ShieldCheck,
    group: "About MoviBox",
    holds: "privacy notice license use notice third-party notices terms",
  },
  {
    name: "About & diagnostics",
    icon: Info,
    group: "About MoviBox",
    holds: worded(
      "version logs diagnostic export licenses preview scenario quit",
      "version logs diagnostic export licenses",
    ),
  },
];

/** Every section this device has a use for. A phone has no keyboard shortcuts to set. */
export const sections = everySection.filter(({ name }) => !handheld || name !== "Shortcuts");

export const settingsSections = sections.map((section) => section.name);

/** Every word of the query must appear in the section's name or in what it holds. */
export function matchingSections(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return sections;
  return sections.filter((section) => {
    const text = `${section.name} ${section.holds}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The given sections under their headings, in the order they are listed. */
export function groupedSections(list: Section[]) {
  return [...new Set(list.map((section) => section.group))].map((group) => ({
    group,
    sections: list.filter((section) => section.group === group),
  }));
}
