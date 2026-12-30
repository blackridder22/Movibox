import type { DownloadHistoryEntry } from "./types";

const day = 24 * 60 * 60 * 1000;

export const statusLabel = {
  completed: "Completed",
  failed: "Failed",
  canceled: "Canceled",
} as const;

export const ranges = ["Last 7 days", "Last 30 days", "All time"] as const;
export type Range = (typeof ranges)[number];

const rangeDays: Record<Range, number> = {
  "Last 7 days": 7,
  "Last 30 days": 30,
  "All time": Infinity,
};

export function inRange(entry: DownloadHistoryEntry, range: Range) {
  return Date.now() - entry.finishedAt <= rangeDays[range] * day;
}

export function finishedLabel(value: number) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(value);
}

export function timeLabel(value: number) {
  return new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(value);
}

export function dayLabel(value: number) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const key = date.toDateString();
  if (key === today.toDateString()) return "Today";
  if (key === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(date);
}

/** Entries under their day, in the order given. */
export function groupByDay(entries: DownloadHistoryEntry[]) {
  const groups: { day: string; entries: DownloadHistoryEntry[] }[] = [];
  for (const entry of entries) {
    const label = dayLabel(entry.finishedAt);
    const last = groups.at(-1);
    if (last?.day === label) last.entries.push(entry);
    else groups.push({ day: label, entries: [entry] });
  }
  return groups;
}

export function sourceLabel(entry: DownloadHistoryEntry) {
  return entry.trigger === "monitoring" ? "Monitoring rule" : "Manual download";
}

// `startedAt` is when the job was added, and a retry keeps the first attempt's time. Only a first
// attempt says how long the download took, and that still counts time in the queue or on pause.
function elapsed(entry: DownloadHistoryEntry) {
  return entry.attempt === 1 ? Math.max(0, entry.finishedAt - entry.startedAt) : 0;
}

export function durationLabel(entry: DownloadHistoryEntry) {
  const time = elapsed(entry);
  if (!time) return "";
  const minutes = Math.round(time / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** Speeds in MB/s, oldest first, for the completed entries that have a size and a duration. */
export function speeds(entries: DownloadHistoryEntry[]) {
  const timed = entries
    .filter((entry) => entry.status === "completed" && entry.size > 0 && elapsed(entry) > 0)
    .sort((a, b) => a.finishedAt - b.finishedAt);
  const perSecond = (gigabytes: number, time: number) => (gigabytes * 1e6) / time;
  return {
    average: timed.length
      ? perSecond(
          timed.reduce((sum, entry) => sum + entry.size, 0),
          timed.reduce((sum, entry) => sum + elapsed(entry), 0),
        )
      : 0,
    each: timed.map((entry) => perSecond(entry.size, elapsed(entry))),
  };
}

/** The log stores an event as "level · message". */
export function parseEvent(event: string) {
  const [, level, message] = /^(info|warn|warning|error) · (.+)$/s.exec(event) ?? [];
  return {
    tone: level === "error" ? "error" : level?.startsWith("warn") ? "warning" : "idle",
    message: message ?? event,
  };
}
