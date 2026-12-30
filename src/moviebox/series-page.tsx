import { useState, type CSSProperties } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { native } from "./backend";
import { BundleReview } from "./bridge";
import { EpisodeSources } from "./episode-sources";
import { Check, ChevronRight, Monitor as MonitorIcon } from "./icons";
import { countLabel } from "./library-files";
import { isWatching } from "./monitoring-rules";
import { Presence } from "./motion";
import { navigate, routeParam } from "./routing";
import { EpisodeTable, type Episode } from "./series-episodes";
import { SeriesInspector } from "./series-inspector";
import { DemoReview } from "./series-review";
import { useSlice } from "./store";
import { HistoryButtons, TitleMeta } from "./title-details";
import { useTitleKeys } from "./title-download";
import { Credits, TrailerButton } from "./title-inspector";
import { Actions, Choice, Tabs } from "./ui";
import type { DemoState, Media } from "./types";
import "./series-page.css";

type Monitor = (id: string, episodes?: number[], season?: number) => void;

const maxSeasonTabs = 8;
const seasonName = (season: number) => (season === 0 ? "Specials" : `Season ${season}`);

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

/** A series' own page: the episodes of one season, with the download of the selected ones beside it. */
export function Season({ media, onMonitor }: { media: Media; onMonitor: Monitor }) {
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
  useTitleKeys({ A: () => setSelected(missing), Enter: openReview });
  return (
    <>
      <section className="page title-page series-page">
        <header className="stage-bar">
          <HistoryButtons />
          <nav className="crumbs" aria-label="Breadcrumb">
            <a href="#/discover">Discover</a>
            <ChevronRight size={13} />
            <span aria-current="page">{media.title}</span>
          </nav>
          <span className="spacer" />
          <TrailerButton media={media} />
          {rule ? (
            <>
              <button
                className={`chip ${rule.status === "paused" ? "" : "selected"}`}
                title="Open the monitoring rule"
                onClick={() => navigate("monitoring", rule.id)}
              >
                <MonitorIcon size={14} />
                {rule.status === "paused" ? "Monitoring paused" : "Monitoring"}
              </button>
              <Actions
                label={`More actions for ${media.title}`}
                items={[{ label: "Add another rule", run: () => onMonitor(media.id) }]}
              />
            </>
          ) : (
            <button className="chip" onClick={() => onMonitor(media.id)}>
              <MonitorIcon size={14} />
              Monitor series
            </button>
          )}
        </header>
        <div className="title-hero enter">
          <TitleArt key={media.id} media={media} />
          <img className="title-hero-poster" src={media.poster} alt="" />
          <div className="title-hero-copy">
            <TitleMark media={media} />
            {/* A series states its season count where a movie states its running time. */}
            <TitleMeta
              media={{
                ...media,
                year: media.year.slice(0, 4),
                runtime: regularSeasons ? countLabel(regularSeasons, "season") : "",
              }}
            />
            {media.description && <p className="hero-blurb">{media.description}</p>}
          </div>
        </div>
        <Credits media={media} />
        <section
          className="title-section enter"
          aria-label="Episodes"
          style={{ "--i": 1 } as CSSProperties}
        >
          <div className="section-bar">
            {seasons.length <= maxSeasonTabs ? (
              <Tabs
                segmented
                value={String(season)}
                onChange={(value) => changeSeason(Number(value))}
                items={seasons.map((value) => ({ value: String(value), label: seasonName(value) }))}
              />
            ) : (
              <Choice
                label="Season"
                value={seasonName(season)}
                options={seasons.map(seasonName)}
                onChange={(name) =>
                  changeSeason(seasons.find((value) => seasonName(value) === name)!)
                }
              />
            )}
            <span>
              {countLabel(episodes.length, "episode")} · {chosen.length} selected
            </span>
            <span className="spacer" />
            <button
              className={`chip ${allChosen ? "selected" : ""}`}
              aria-pressed={allChosen}
              disabled={!missing.length}
              onClick={() => setSelected(allChosen ? [] : missing)}
            >
              {allChosen && <Check size={13} />}
              Select missing · {missing.length}
            </button>
          </div>
          <EpisodeTable
            label={seasonName(season)}
            episodes={episodes}
            owned={owned}
            chosen={chosen}
            jobs={jobs.filter((job) => job.mediaId === media.id && job.season === season)}
            onToggle={toggle}
            onSources={setSourcesFor}
          />
        </section>
      </section>
      <SeriesInspector
        media={media}
        season={seasonName(season)}
        episodes={episodes}
        chosen={chosen}
        method={method}
        onMethod={setMethod}
        destination={destination}
        onDestination={setDestination}
        onClear={() => setSelected([])}
        onDownload={openReview}
        onMonitor={() => onMonitor(media.id, undefined, season)}
      />
      <Presence>
        {sourcesFor && (
          <EpisodeSources
            key={`sources-${season}-${sourcesFor.episode}`}
            media={media}
            season={season}
            episode={sourcesFor.episode}
            title={sourcesFor.title}
            destination={destination}
            onClose={() => setSourcesFor(undefined)}
            onMonitor={() => onMonitor(media.id, [sourcesFor.episode], season)}
          />
        )}
      </Presence>
      <Presence>
        {review &&
          (native ? (
            <BundleReview
              key="bundle"
              media={media}
              season={season}
              episodes={review}
              method={method}
              destination={destination}
              onClose={closeReview}
              onMonitor={onMonitor}
            />
          ) : (
            <DemoReview
              key="demo-review"
              media={media}
              season={season}
              episodes={review}
              destination={destination}
              onClose={closeReview}
              onMonitor={onMonitor}
            />
          ))}
      </Presence>
    </>
  );
}
