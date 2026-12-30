import { titleIds } from "./rule-defaults.ts";
import type { Media, WatchState } from "./types";

type Watched = WatchState["episodes"];

/** Playback paused on another device, as Trakt reports it. */
export type Paused = {
  mediaId: string;
  /** Percent watched. */
  progress: number;
  pausedAt: number;
  season?: number;
  episode?: number;
};

export type ContinueEntry = {
  media: Media;
  /** When this title was last watched or paused. */
  at: number;
  season?: number;
  episode?: number;
  episodeTitle?: string;
  progress?: number;
};

const position = (item: { season: number; episode: number }) =>
  item.season * 100_000 + item.episode;

/**
 * The first unwatched episode after the furthest one watched, or else the earliest one skipped.
 * Specials do not count, and an episode that has not aired cannot be next.
 */
export function nextEpisode(media: Media, watched: Watched, now = Date.now()) {
  const seen = new Set(watched.map(position));
  const furthest = Math.max(...watched.filter((item) => item.season > 0).map(position));
  const episodes = media.episodes
    .filter((item) => item.season > 0)
    .sort((a, b) => position(a) - position(b));
  const dates = episodes.map((item) => Date.parse(item.released));
  const undated = dates.every(Number.isNaN);
  const lastAired = dates.reduce((last, date, index) => (date <= now ? index : last), -1);
  // An episode without a date has aired when a later one has.
  const open = episodes.filter(
    (item, index) =>
      !seen.has(position(item)) &&
      (undated || (Number.isNaN(dates[index]) ? index < lastAired : dates[index]! <= now)),
  );
  return open.find((item) => position(item) > furthest) ?? open[0];
}

/**
 * Started titles with something left to watch, newest activity first. The local watch state
 * decides; paused playback adds progress, or a title of its own when it is the newer activity.
 */
export function continueWatching({
  watchStates,
  paused,
  mediaById,
  now = Date.now(),
}: {
  watchStates: WatchState[];
  paused: Paused[];
  mediaById: (id: string) => Media;
  now?: number;
}) {
  const entries = new Map<string, ContinueEntry>();
  const local = new Map<string, WatchState>();
  /** Started series whose episodes are not known yet, newest activity first. */
  const unknown: { id: string; at: number }[] = [];
  const lastWatched = (state: WatchState) =>
    Math.max(0, ...state.episodes.map((item) => item.watchedAt));

  for (const state of watchStates) {
    const media = mediaById(state.mediaId);
    for (const id of new Set([state.mediaId, ...titleIds(media)])) local.set(id, state);
    if (!state.episodes.some((item) => item.season > 0)) continue;
    const at = lastWatched(state);
    if (!media.episodes.length) {
      unknown.push({ id: state.mediaId, at });
      continue;
    }
    const next = nextEpisode(media, state.episodes, now);
    if (next)
      entries.set(state.mediaId, {
        media,
        at,
        season: next.season,
        episode: next.episode,
        episodeTitle: next.title,
      });
  }

  const handled = new Set<string>();
  for (const item of [...paused].sort((a, b) => b.pausedAt - a.pausedAt)) {
    const media = mediaById(item.mediaId);
    const ids = titleIds(media);
    const state = ids.map((id) => local.get(id)).find((found) => found !== undefined);
    const key = state?.mediaId ?? media.id;
    if (handled.has(key)) continue;
    const finishedAt =
      item.episode === undefined
        ? state?.movieWatchedAt
        : state?.episodes.find(
            (watched) => watched.season === item.season && watched.episode === item.episode,
          )?.watchedAt;
    if (finishedAt && finishedAt >= item.pausedAt) continue;
    handled.add(key);
    const { season, episode, progress } = item;
    const next = entries.get(key);
    if (next && next.season === season && next.episode === episode)
      entries.set(key, { ...next, progress, at: Math.max(next.at, item.pausedAt) });
    else if (!state || lastWatched(state) <= item.pausedAt)
      entries.set(key, { media, at: item.pausedAt, season, episode, progress });
  }

  return {
    entries: [...entries.values()].sort((a, b) => b.at - a.at),
    unknown: unknown.sort((a, b) => b.at - a.at).map((item) => item.id),
  };
}

export const episodeCode = (entry: { season?: number; episode?: number }) =>
  entry.episode === undefined ? "" : `S${entry.season} · E${entry.episode}`;
