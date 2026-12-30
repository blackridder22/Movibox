import type { Job, WatchState } from "./types";

export type WatchedMark = {
  mediaId: string;
  watched: boolean;
  season?: number;
  episodes?: number[];
};

/**
 * The downloads a watched mark makes pointless: for the same title, not started yet, and covering
 * nothing but what is being marked now. The desktop app applies this rule itself; this is the
 * browser preview's copy of it. `earlier` is what was already marked watched for the title.
 */
export function queuedNowWatched(jobs: Job[], mark: WatchedMark, earlier?: WatchState): Job[] {
  if (!mark.watched) return [];
  const movie = mark.season === undefined && !mark.episodes?.length;
  if (movie && earlier?.movieWatchedAt) return [];
  const season = mark.season ?? 1;
  const marked = new Set(
    (mark.episodes ?? []).filter(
      (episode) =>
        !earlier?.episodes.some((item) => item.season === season && item.episode === episode),
    ),
  );
  return jobs.filter(
    (job) =>
      job.mediaId === mark.mediaId &&
      (job.status === "queued" || job.status === "scheduled") &&
      (job.episodes.length
        ? !movie && job.season === season && job.episodes.every((episode) => marked.has(episode))
        : movie),
  );
}

/** What the user is told when a watched mark canceled downloads. */
export const canceledNote = (count: number) =>
  count === 1
    ? "1 queued download was canceled because you marked it watched."
    : `${count} queued downloads were canceled because you marked them watched.`;
