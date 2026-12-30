import type { DownloadHistoryEntry, LibraryEntry, Media } from "./types";

/** One poster in the library: a movie file, or every downloaded file of a series. */
export type LibraryItem = {
  key: string;
  media: Media;
  entries: LibraryEntry[];
  watched: boolean;
  /** When the newest file finished downloading, if the download history still has it. */
  addedAt: number;
  /** Position of the newest file in the store, which lists files in the order they were added. */
  order: number;
};

const newFor = 3 * 24 * 60 * 60 * 1000;

export function amount(gigabytes: number) {
  if (gigabytes >= 1000) return `${(gigabytes / 1000).toFixed(2)} TB`;
  if (gigabytes >= 100) return `${Math.round(gigabytes)} GB`;
  if (gigabytes >= 1) return `${gigabytes.toFixed(1)} GB`;
  return `${Math.round(gigabytes * 1000)} MB`;
}

export const totalSize = (entries: LibraryEntry[]) =>
  entries.reduce((total, file) => total + file.size, 0);

/** "4K · English" is stored as one label; the resolution always comes first. */
export const resolution = (file: Pick<LibraryEntry, "quality">) =>
  file.quality?.split(" · ")[0] ?? "";

export function episodeCount(entries: LibraryEntry[]) {
  return new Set(
    entries.flatMap((file) => file.episodes.map((episode) => `${file.season}:${episode}`)),
  ).size;
}

export function countLabel(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function itemSubtitle({ media, entries }: LibraryItem) {
  const size = totalSize(entries);
  const lead =
    media.kind === "movie"
      ? resolution(entries[0]!)
      : countLabel(episodeCount(entries) || entries.length, "episode");
  return [lead, size > 0 && amount(size)].filter(Boolean).join(" · ");
}

export function itemBadge(item: LibraryItem, now: number, allMissing: boolean) {
  const missing = allMissing
    ? item.entries.length
    : item.entries.filter((file) => file.missing).length;
  if (missing) return missing === item.entries.length ? "Missing" : `${missing} missing`;
  if (item.watched) return "Watched";
  return item.addedAt && now - item.addedAt < newFor ? "New" : undefined;
}

/**
 * The finished download behind each file. The desktop app gives a file the id of its download
 * job; preview files have their own ids, so there the title and episodes have to agree.
 */
export function downloadsByFile(
  library: LibraryEntry[],
  history: DownloadHistoryEntry[],
  exact: boolean,
) {
  const latest = new Map<string, DownloadHistoryEntry>();
  for (const entry of history) {
    if (entry.status !== "completed") continue;
    const key = exact ? entry.jobId : entry.mediaId;
    const known = latest.get(key);
    if (!known || known.finishedAt < entry.finishedAt) latest.set(key, entry);
  }
  const downloads = new Map<string, DownloadHistoryEntry>();
  for (const file of library) {
    const entry = latest.get(exact ? file.id : file.mediaId);
    if (!entry) continue;
    const same =
      exact ||
      !file.episodes.length ||
      (entry.season === file.season &&
        entry.episodes.some((episode) => file.episodes.includes(episode)));
    if (same) downloads.set(file.id, entry);
  }
  return downloads;
}

export function addedLabel(at: number) {
  const date = new Date(at);
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return `Added today ${time}`;
  if (date.toDateString() === yesterday.toDateString()) return `Added yesterday ${time}`;
  return `Added ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date)}`;
}

const providers: Record<string, string> = { torbox: "TorBox", realdebrid: "Real-Debrid" };

export function sourceLabel(download: DownloadHistoryEntry) {
  const provider = download.provider
    ? (providers[download.provider] ?? download.provider)
    : "Direct link";
  return `${provider} · ${download.trigger === "monitoring" ? "monitoring rule" : "manual download"}`;
}

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** A folder inside the library as "Movies / Title (2023)"; any other folder in full. */
export function shortFolder(folder: string, root: string) {
  const parts = (path: string) => path.split(/[\\/]/).filter(Boolean);
  const inside = parts(folder);
  const base = /^([\\/]|[a-z]:)/i.test(root) ? parts(root) : [];
  if (base.some((part, index) => part !== inside[index])) return folder;
  return inside.slice(base.length).join(" / ") || "Library folder";
}
