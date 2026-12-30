import { native } from "./backend";
import { handheld, worded } from "./device";
import type { Job, JobStatus } from "./types";

/** The order the status groups are listed in. */
export const queueOrder: JobStatus[] = [
  "active",
  "preparing",
  "queued",
  "scheduled",
  "paused",
  "failed",
];

export const statusLabel = (status: JobStatus) =>
  ({
    active: "Active",
    queued: "Queued",
    paused: "Paused",
    failed: "Failed",
    completed: "Completed",
    preparing: "Preparing",
    scheduled: "Scheduled",
    canceled: "Canceled",
  })[status];

export function statusText(j: Job) {
  if (native) {
    if (j.status === "active") return `${j.progress.toFixed(1)}% · ${j.speed} MB/s`;
    if (j.status === "failed") return j.error || "Transfer failed";
    if (j.status === "preparing" && j.cloud)
      return `${j.cloud.provider}: ${j.cloud.message}${j.cloud.phase === "cloud_downloading" ? ` · ${j.cloud.progress.toFixed(1)}%` : ""}`;
    return {
      queued: "Waiting for a transfer slot",
      preparing: "Preparing source",
      scheduled: "Waiting for download window",
      paused: "Paused",
      completed: worded("Saved to disk", "Saved on this phone"),
      canceled: "Canceled",
    }[j.status];
  }
  return {
    active: `${j.progress}% · ${j.speed} MB/s`,
    queued: "Queued · starts when a slot opens",
    paused: "Paused",
    failed: "Source link expired",
    completed: "Completed · saved to Movies",
    preparing: "Preparing source · waiting for TorBox",
    scheduled: "Scheduled · waiting for download window",
    canceled: "Canceled",
  }[j.status];
}

export function timeLeft(j: Job) {
  if (j.status !== "active" || j.speed <= 0) return "—";
  const minutes = Math.max(
    1,
    Math.round((j.size * 1024 * (100 - j.progress)) / 100 / j.speed / 60),
  );
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

// Until the total is known, the backend reports what has arrived as the size and no progress.
const sizeKnown = (j: Job) => j.progress > 0 || !j.receivedBytes;

export function amounts(j: Job) {
  const done = (
    j.receivedBytes === undefined ? (j.size * j.progress) / 100 : j.receivedBytes / 1e9
  ).toFixed(1);
  return { done, total: sizeKnown(j) && j.size ? j.size.toFixed(1) : undefined };
}

// Rounded down, so a transfer never reads 100% before it is finished.
export const percent = (j: Job) => (sizeKnown(j) ? `${Math.floor(j.progress)}%` : "—");

function episodeLine(j: Job) {
  if (!j.episodes.length) return "";
  const episodes = [...j.episodes].sort((a, b) => a - b);
  const runs = episodes.reduce<[number, number][]>((found, episode) => {
    const last = found.at(-1);
    if (last && episode <= last[1] + 1) last[1] = episode;
    else found.push([episode, episode]);
    return found;
  }, []);
  return `S${j.season} ${runs.map(([from, to]) => (from === to ? `E${from}` : `E${from} – E${to}`)).join(", ")}`;
}

export const qualityLine = (j: Job) => [episodeLine(j), j.quality].filter(Boolean).join(" · ");

/** What the main control of a download does in its current state. */
export function primaryAction(j: Job): "open" | "pause" | "retry" | "reveal" | "resume" | "start" {
  if (j.status === "active" || (native && j.status === "preparing")) return "pause";
  if (j.status === "failed") return "retry";
  if (j.status === "completed") return handheld ? "open" : "reveal";
  return j.status === "paused" ? "resume" : "start";
}

/** Splits a saved file's path. A destination that is only a folder has no file name. */
export function splitDestination(path: string) {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name = path.slice(at + 1);
  const extension = name.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toUpperCase();
  return extension
    ? { folder: path.slice(0, at) || path, file: name, format: extension }
    : { folder: path, file: undefined, format: undefined };
}
