import { hasUpgrade, isWatching, resultCode } from "./monitoring-rules.ts";
import { heightLabel, sizeLabel, type SourceProblem, type SourceView } from "./source-rows.ts";
import type { Job, Media, Rule } from "./types";

type Tone = "ok" | "warning" | "error" | "idle";

const underway = ["active", "queued", "preparing", "scheduled"];

/** The figures on the dock: downloads under way, and monitors that found something. */
export function dockCounts(jobs: Job[], rules: Rule[]) {
  return {
    downloads: jobs.filter((job) => underway.includes(job.status)).length,
    monitoring: rules.filter(
      (rule) => isWatching(rule) && (hasUpgrade(rule) || resultCode(rule) === "found"),
    ).length,
  };
}

export const badgeLabel = (count: number) => (count > 99 ? "99+" : String(count));

const longestGenres = 22;

/** The line under a title: year, `length` (running time or season count), genres and rating. */
export function titleFacts(
  media: Pick<Media, "year" | "genres" | "rating">,
  length: string,
  ratedBy: "IMDb" | "TMDB",
): string[] {
  const pair = media.genres.slice(0, 2).join(" · ");
  return [
    media.year.slice(0, 4),
    length,
    pair.length > longestGenres ? media.genres[0]! : pair,
    media.rating > 0 ? `${ratedBy} ${media.rating.toFixed(1)}` : "",
  ].filter(Boolean);
}

const shortFormat = (hdr: string) => (/^dolby vision$/i.test(hdr) ? "DV" : hdr);

const isCached = (row: SourceView) => row.state === "ready" || row.state === "direct";

export const cachedCount = (rows: SourceView[]) => rows.filter(isCached).length;

/** Where the featured movie stands, in one line. */
export function readyLine({
  release,
  loading,
  connected,
  problem,
  provider,
}: {
  release?: SourceView;
  loading: boolean;
  connected: boolean;
  problem?: SourceProblem;
  provider: string;
}): { tone: Tone; text: string } {
  if (loading) return { tone: "idle", text: "Looking for sources…" };
  if (!release) return { tone: "warning", text: problem?.title ?? "No source found yet" };
  if (!connected && release.state !== "direct")
    return { tone: "warning", text: `Connect ${provider} to download` };
  const what = [
    [heightLabel(release.height), shortFormat(release.hdr)].filter(Boolean).join(" "),
    release.size ? sizeLabel(release.size) : "",
  ].filter(Boolean);
  const line = (first: string, last?: string) => [first, ...what, last].filter(Boolean).join(" · ");
  switch (release.state) {
    case "ready":
      return { tone: "ok", text: line(`Cached on ${provider}`, "instant") };
    case "direct":
      return { tone: "ok", text: line("Direct link", "instant") };
    case "checking":
      return { tone: "idle", text: line(`Checking ${provider}`) };
    case "prepare":
      return { tone: "warning", text: line("Not cached", "prepared first") };
    case "blocked":
      return { tone: "error", text: release.availability || release.stateLabel };
  }
}

const states: Record<SourceView["state"], { tone: Tone; label: string }> = {
  ready: { tone: "ok", label: "Cached" },
  direct: { tone: "ok", label: "Direct link" },
  checking: { tone: "idle", label: "Checking…" },
  prepare: { tone: "warning", label: "To prepare" },
  blocked: { tone: "error", label: "Can't download" },
};

/** A release in the two short lines a phone has room for. */
export function phoneSource(row: SourceView) {
  const title = [heightLabel(row.height), row.type].filter(Boolean).join(" ");
  // A cinema recording is named in the title, so the same words are not repeated under it.
  const why = row.blocked
    ? row.availability
    : /^cinema recording$/i.test(row.fitNote)
      ? ""
      : row.fitNote;
  const tag: { tone: Tone; label: string } | undefined = row.best
    ? { tone: "ok", label: "Best match" }
    : row.state === "prepare"
      ? { tone: "warning", label: "Not cached" }
      : undefined;
  return {
    title: title || row.headline,
    detail: why || [row.hdr || row.codec, row.audio].filter(Boolean).join(" · "),
    warns: !!why,
    tag,
    state: states[row.state],
  };
}

export const sourceFilters = ["All", "4K", "1080p", "Cached"] as const;
export type SourceFilter = (typeof sourceFilters)[number];

export function filterSources(rows: SourceView[], filter: SourceFilter) {
  if (filter === "All") return rows;
  if (filter === "Cached") return rows.filter(isCached);
  return rows.filter((row) => heightLabel(row.height) === filter);
}

/** Where an Android phone keeps videos, as "storage.place" answers. */
export type VideoPlace = {
  /** In the phone's shared Movies folder. Otherwise in MoviBox's own storage. */
  shared: boolean;
  /** Android has a switch that allows the shared folder. */
  offered: boolean;
  folder: string;
  /** The folder in MoviBox's own storage, where videos went while `shared` was off. */
  own: string;
};

/** The place in a few words, for a summary. */
export function placeLabel(place: VideoPlace | undefined) {
  return place?.shared ? "Movies › MoviBox on this phone" : "MoviBox’s own storage on this phone";
}

/** True when one of the files is kept inside the folder. */
export function keptIn(paths: string[], folder: string) {
  return paths.some((path) => path.startsWith(`${folder}/`));
}
