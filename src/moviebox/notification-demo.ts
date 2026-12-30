// What the notification list of the browser preview holds: one entry of each kind, each about a
// download, file or monitor the preview really has.
import type { AppNotification } from "./types";

const hour = 60 * 60 * 1000;

const entry = (
  hoursAgo: number,
  read: boolean,
  kind: AppNotification["kind"],
  title: string,
  body: string,
  page: AppNotification["target"]["page"],
  id: string,
) => ({ hoursAgo, read, kind, title, body, page, id });

export function demoNotifications(now: number): AppNotification[] {
  return [
    entry(
      0.3,
      false,
      "ready",
      "Ready to watch",
      "Past Lives is in your library.",
      "library",
      "file-past-lives",
    ),
    entry(
      1,
      false,
      "failed",
      "Download failed",
      "Blade Runner 2049: The link from your debrid account expired before the download started.",
      "downloads",
      "job-blade-runner-2049",
    ),
    entry(
      2,
      false,
      "attention",
      "Monitor needs attention",
      "Foundation: Your debrid account did not accept its key. Connect it again to keep checking.",
      "monitoring",
      "rule-foundation",
    ),
    entry(
      5,
      true,
      "found",
      "Found, downloading",
      "Dune: Download started.",
      "monitoring",
      "rule-dune",
    ),
    entry(
      26,
      true,
      "ready",
      "Ready to watch",
      "Severance · Season 1 is in your library · 2 episodes",
      "library",
      "file-severance",
    ),
    entry(
      50,
      true,
      "upgraded",
      "Upgrade ready",
      "The Batman: the 4K copy replaced the older one in your library.",
      "library",
      "file-the-batman",
    ),
    entry(
      74,
      true,
      "stale",
      "Still searching",
      "Dark: Nothing found for 7 days. 14 releases were below 4K and 6 had English audio only. Nothing was a cinema recording.",
      "monitoring",
      "rule-dark",
    ),
  ].map(({ hoursAgo, read, kind, title, body, page, id }) => ({
    id: `notification-${id}`,
    at: now - hoursAgo * hour,
    kind,
    title,
    body,
    target: { page, id },
    read,
  }));
}
