// What creating a monitor would do for one title: what is out, what the user has watched or
// owns, what would be downloaded, and whether the title is monitored already.
import { ruleScope, type Scope } from "./monitoring-scope.ts";
import { titleIds } from "./rule-defaults.ts";
import { releaseTime } from "./upcoming-episodes.ts";
import type { LibraryEntry, Media, Rule, WatchState } from "./types";

const key = (season: number, episode: number) => `${season}:${episode}`;

export const episodeCode = (season: number, episode: number) =>
  `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

/** Every ID the title can be stored under, including the one a rule or the route names it by. */
export const idsOf = (media: Media, alias?: string) =>
  new Set(alias ? [alias, ...titleIds(media)] : titleIds(media));

export type Seen = {
  movieWatched: boolean;
  /** A file of the movie is on disk. */
  movieOwned: boolean;
  watched: Set<string>;
  /** Episodes with a file on disk. */
  owned: Set<string>;
};

/** What the user has watched and has on disk of a title, under any of its IDs. */
export function seenOf(
  ids: Set<string>,
  watchStates: WatchState[],
  library: Pick<LibraryEntry, "mediaId" | "season" | "episodes" | "missing">[],
): Seen {
  const states = watchStates.filter((state) => ids.has(state.mediaId));
  const files = library.filter((file) => ids.has(file.mediaId) && !file.missing);
  return {
    movieWatched: states.some((state) => !!state.movieWatchedAt),
    movieOwned: files.some((file) => !file.episodes.length),
    watched: new Set(
      states.flatMap((state) => state.episodes.map((item) => key(item.season, item.episode))),
    ),
    owned: new Set(
      files.flatMap((file) => file.episodes.map((episode) => key(file.season, episode))),
    ),
  };
}

export type Progress = {
  /** False when the catalog has no dated episode for what the scope covers. */
  known: boolean;
  /** Episodes the scope covers that are out. */
  out: number;
  watched: number;
  /** Out, not watched, and already on disk. */
  owned: number;
  /** Out and neither watched nor on disk: what a first check would look for. */
  rest: number;
  /** The first covered episode with a date ahead. */
  next?: { season: number; episode: number; at: number };
};

/** Counts the episodes a scope covers. "New episodes" covers nothing that is already out. */
export function progressOf(
  episodes: Media["episodes"],
  { scope, season }: { scope: Scope; season: number },
  seen: Pick<Seen, "watched" | "owned">,
  now: number,
): Progress {
  const progress: Progress = { known: false, out: 0, watched: 0, owned: 0, rest: 0 };
  for (const item of episodes) {
    if (item.season < 1 || item.episode < 1) continue;
    if (scope === "season" && item.season !== season) continue;
    const at = releaseTime(item.released);
    if (at === undefined) continue;
    progress.known = true;
    if (at > now) {
      if (!progress.next || at < progress.next.at)
        progress.next = { season: item.season, episode: item.episode, at };
      continue;
    }
    if (scope === "new") continue;
    const id = key(item.season, item.episode);
    progress.out++;
    if (seen.watched.has(id)) progress.watched++;
    else if (seen.owned.has(id)) progress.owned++;
    else progress.rest++;
  }
  return progress;
}

const shortDate = (value: number, locale?: string) =>
  new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(value);

/** One sentence under a "What to download" choice: what happens for this title. */
export function scopeSentence(
  { scope, season }: { scope: Scope; season: number },
  { known, out, watched, owned, rest, next }: Progress,
  locale?: string,
) {
  if (scope === "new") {
    const left = "Episodes that are already out are left alone.";
    if (next)
      return `${left} MoviBox downloads each new one, starting with ${episodeCode(next.season, next.episode)} on ${shortDate(next.at, locale)}.`;
    return known
      ? `${left} MoviBox downloads each new one when it airs. No date is announced yet.`
      : `${left} MoviBox downloads each new one when it airs.`;
  }
  const one = scope === "season";
  const later = one ? "each later one of this season" : "each new one";
  if (!known)
    return one
      ? `MoviBox downloads every episode of season ${season} you have not watched, then ${later}.`
      : `MoviBox downloads every episode you have not watched, then ${later}.`;
  if (!out)
    return `No episode${one ? ` of season ${season}` : ""} is out yet. MoviBox downloads each one when it airs.`;
  const facts = [
    watched &&
      `you have watched ${watched === out && out > 1 ? `all ${out}` : watched === out ? "it" : watched}`,
    owned &&
      `${out === 1 ? "it is" : owned === out ? `all ${out} are` : owned === 1 ? "1 is" : `${owned} are`} in your library`,
  ].filter(Boolean);
  const start = `${one ? `Season ${season}: ` : ""}${count(out, "episode")} ${out === 1 ? "is" : "are"} out${facts.length ? `; ${facts.join(" and ")}` : ""}.`;
  if (!rest) return `${start} MoviBox has nothing to download now and gets ${later} when it airs.`;
  const what = rest < out ? `the other ${rest}` : out === 1 ? "it" : `all ${out}`;
  return `${start} MoviBox downloads ${what} and ${later}.`;
}

export type Notice = { title: string; text: string };

/**
 * Said before a monitor is created when everything it would cover is already watched or on disk:
 * what the monitor would still do, if anything.
 */
export function coverNotice(
  kind: Media["kind"],
  { scope }: { scope: Scope },
  { out, watched, owned, rest }: Progress,
  { movieWatched, movieOwned }: Pick<Seen, "movieWatched" | "movieOwned">,
  /** A better copy than the file on disk could be asked for. */
  canUpgrade = false,
): Notice | undefined {
  if (kind === "movie") {
    if (movieWatched)
      return {
        title: "You have already watched this movie",
        text: "MoviBox does not download a title you have watched, so this monitor would have nothing to do. Mark the movie as not watched first if you want it again.",
      };
    if (movieOwned)
      return {
        title: "This movie is already in your library",
        text: canUpgrade
          ? "This monitor would have nothing to download. To replace your file with a better copy, choose Quality upgrade above."
          : "This monitor would have nothing to download.",
      };
    return undefined;
  }
  if (scope === "new" || !out || rest) return undefined;
  const later =
    scope === "season"
      ? "It still downloads later episodes of this season when they air."
      : "It still downloads new episodes when they air.";
  return {
    title:
      watched === out
        ? "You have already watched every episode that is out"
        : owned === out
          ? "Every episode that is out is already in your library"
          : "Every episode that is out is watched or in your library",
    text: `This monitor has nothing to download now. ${later}`,
  };
}

type Covered = Pick<Rule, "id" | "mediaId" | "upgrade" | "scope" | "future" | "season">;

export type Existing = {
  rule: Rule;
  /** It covers the same thing, so a second monitor would be refused. */
  same: boolean;
};

/**
 * The monitors that already exist for a draft's title, the ones covering the same thing first.
 * Two monitors cover the same thing when both are for new releases or both are upgrades, and
 * the title is a movie, or one of them is not limited to a season, or both name the same season.
 */
export function existingMonitors(
  rules: Rule[],
  draft: Covered,
  media: Media,
  titleOf: (id: string) => Media,
): Existing[] {
  const ids = idsOf(media, draft.mediaId);
  const season = ruleScope(draft).season;
  return rules
    .filter(
      (rule) =>
        rule.id !== draft.id &&
        (ids.has(rule.mediaId) || titleIds(titleOf(rule.mediaId)).some((id) => ids.has(id))),
    )
    .map((rule) => {
      const other = ruleScope(rule).season;
      const overlaps = media.kind === "movie" || !season || !other || season === other;
      return { rule, same: !!rule.upgrade === !!draft.upgrade && overlaps };
    })
    .sort((a, b) => Number(b.same) - Number(a.same));
}

const refusal = /^This title already has a monitor: (.+)$/;

/** The monitor named by the desktop app when it refuses a second one for the same title. */
export const refusedFor = (message: string) => message.match(refusal)?.[1];
