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

type Section = {
  name: string;
  icon: ComponentType<{ size?: number }>;
  /** What the section holds, so a search for a setting finds the section it lives in. */
  holds: string;
};

export const sections: Section[] = [
  {
    name: "Providers",
    icon: Plug,
    holds:
      "TorBox Real-Debrid account API key token connect default provider source preference cached",
  },
  {
    name: "Sources & add-ons",
    icon: ListFilter,
    holds:
      "Stremio add-on addon manifest source timeout catalog order indexer Torznab Prowlarr Jackett",
  },
  {
    name: "Subtitles",
    icon: Subtitles,
    holds: "OpenSubtitles captions preferred language exact match hash add-ons account",
  },
  {
    name: "Catalog",
    icon: LayoutGrid,
    holds: "TMDB Discover catalog provider metadata language posters read access token",
  },
  {
    name: "Trakt",
    icon: ListChecks,
    holds: "watched history sync import account client ID watchlist continue watching refresh",
  },
  {
    name: "Media server",
    icon: Tv,
    holds: "Plex Jellyfin refresh library scan after download server address token API key connect",
  },
  {
    name: "Storage",
    icon: HardDrive,
    holds:
      "library location movie folder series folder filename format free space disk clean up temporary files",
  },
  {
    name: "Backup & restore",
    icon: Archive,
    holds: "create a backup restore recovery copy export import",
  },
  {
    name: "Downloads",
    icon: SlidersHorizontal,
    holds:
      "preferred quality audio language maximum file size concurrent transfers slots speed limit bandwidth retries duplicate files",
  },
  {
    name: "Scheduling",
    icon: Calendar,
    holds:
      "monitoring schedule download window start at sign-in keep running background missed checks",
  },
  {
    name: "Appearance",
    icon: Palette,
    holds:
      "theme dark light accent color density corner radius icon style translucent glass shadows cursor motion animation",
  },
  { name: "Shortcuts", icon: Keyboard, holds: "keyboard hotkeys keys record shortcut" },
  {
    name: "Notifications",
    icon: Bell,
    holds:
      "alerts system download ready finished failed monitor found nothing week titles sound quiet hours test bell",
  },
  { name: "Feedback", icon: MessageSquare, holds: "share your experience report a problem idea" },
  { name: "Updates", icon: RefreshCw, holds: "app updates version check automatically install" },
  {
    name: "Privacy & legal",
    icon: ShieldCheck,
    holds: "privacy notice license use notice third-party notices terms",
  },
  {
    name: "About & diagnostics",
    icon: Info,
    holds: "version logs diagnostic export licenses preview scenario quit",
  },
];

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
