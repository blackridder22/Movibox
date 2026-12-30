import { useState } from "react";
import { native } from "./backend";
import { isWatching } from "./monitoring-rules";
import { routeParam } from "./routing";
import type { Episode } from "./series-episodes";
import { useSlice } from "./store";
import type { DemoState, Media } from "./types";

/** What the preview says one episode takes up, in GB. */
export const previewEpisodeSize = 2.6;

export const seasonName = (season: number) => (season === 0 ? "Specials" : `Season ${season}`);

// The preview lists the same bundled episodes under each season, so a date only shows where it is true.
function episodesOf(media: Media, season: number): Episode[] {
  if (native) return media.episodes.filter((item) => item.season === season);
  if (!media.episodes.length)
    return Array.from({ length: 8 }, (_, i) => ({ title: `Episode ${i + 1}`, episode: i + 1 }));
  return media.episodes.map(({ title, episode, season: from, released }) => ({
    title,
    episode,
    released: from === season ? released : undefined,
  }));
}

const ownedEpisodes = (library: DemoState["library"], id: string, season: number) =>
  library
    .filter((file) => file.mediaId === id && file.season === season && !file.missing)
    .flatMap((file) => file.episodes);

/**
 * One season of a series: its episodes, which of them are selected for download and how, and the
 * dialogs open over it. Shared by the desktop page and the phone page.
 */
export function useSeasonSelection(media: Media) {
  const jobs = useSlice("jobs");
  const library = useSlice("library");
  const preferences = useSlice("preferences");
  const rules = useSlice("rules");
  const requested = Number(routeParam("season"));
  const [season, setSeason] = useState(
    Number.isInteger(requested) && requested > 0 ? requested : 1,
  );
  const missingIn = (value: number) => {
    const owned = ownedEpisodes(library, media.id, value);
    return episodesOf(media, value)
      .map((item) => item.episode)
      .filter((episode) => !owned.includes(episode));
  };
  const episodes = episodesOf(media, season);
  const owned = ownedEpisodes(library, media.id, season);
  const missing = missingIn(season);
  const [selected, setSelected] = useState<number[]>(missing);
  // An episode can reach the library while the page is open; it then leaves the selection.
  const chosen = missing.filter((episode) => selected.includes(episode));
  const allChosen = missing.length > 0 && chosen.length === missing.length;
  const [method, setMethod] = useState("Season pack");
  const [destination, setDestination] = useState(
    native ? preferences.folder : `Series / ${media.title} / ${seasonName(season)}`,
  );
  // The review keeps the episodes it was opened with, so a finished download cannot restart its search.
  const [review, setReview] = useState<number[]>();
  const closeReview = () => setReview(undefined);
  const [sourcesFor, setSourcesFor] = useState<Episode>();
  const openReview = () => {
    if (chosen.length) setReview(chosen);
  };
  const seasons = native ? [...new Set(media.episodes.map((item) => item.season))] : [1, 2];
  const regularSeasons = seasons.filter((value) => value > 0).length;
  const changeSeason = (value: number) => {
    setSeason(value);
    setSelected(missingIn(value));
    if (!native) setDestination(`Series / ${media.title} / ${seasonName(value)}`);
  };
  const toggle = (episode: number) =>
    setSelected((current) =>
      current.includes(episode)
        ? current.filter((item) => item !== episode)
        : [...current, episode],
    );
  const seriesRules = rules.filter((rule) => rule.mediaId === media.id);
  const rule = seriesRules.find(isWatching) ?? seriesRules[0];
  return {
    season,
    seasons,
    regularSeasons,
    changeSeason,
    episodes,
    owned,
    missing,
    jobs: jobs.filter((job) => job.mediaId === media.id && job.season === season),
    chosen,
    allChosen,
    toggle,
    select: setSelected,
    method,
    setMethod,
    destination,
    setDestination,
    review,
    openReview,
    closeReview,
    sourcesFor,
    setSourcesFor,
    /** The monitor this series already has. */
    rule,
  };
}
export type SeasonSelection = ReturnType<typeof useSeasonSelection>;
