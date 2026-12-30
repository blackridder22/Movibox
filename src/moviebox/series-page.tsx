import type { CSSProperties } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { Check, ChevronRight, Monitor as MonitorIcon } from "./icons";
import { countLabel } from "./library-files";
import { navigate } from "./routing";
import { SeasonDialogs } from "./season-dialogs";
import { seasonName, useSeasonSelection } from "./season-selection";
import { EpisodeTable } from "./series-episodes";
import { SeriesInspector } from "./series-inspector";
import { HistoryButtons, TitleMeta } from "./title-details";
import { useTitleKeys } from "./title-download";
import { Credits, TrailerButton } from "./title-inspector";
import { Actions, Choice, Tabs } from "./ui";
import type { Media } from "./types";
import "./series-page.css";

type Monitor = (id: string, episodes?: number[], season?: number) => void;

const maxSeasonTabs = 8;
/** A series' own page: the episodes of one season, with the download of the selected ones beside it. */
export function Season({ media, onMonitor }: { media: Media; onMonitor: Monitor }) {
  const selection = useSeasonSelection(media);
  const { season, seasons, regularSeasons, episodes, owned, missing, chosen, allChosen, rule } =
    selection;
  useTitleKeys({ A: () => selection.select(missing), Enter: selection.openReview });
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
                onChange={(value) => selection.changeSeason(Number(value))}
                items={seasons.map((value) => ({ value: String(value), label: seasonName(value) }))}
              />
            ) : (
              <Choice
                label="Season"
                value={seasonName(season)}
                options={seasons.map(seasonName)}
                onChange={(name) =>
                  selection.changeSeason(seasons.find((value) => seasonName(value) === name)!)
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
              onClick={() => selection.select(allChosen ? [] : missing)}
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
            jobs={selection.jobs}
            onToggle={selection.toggle}
            onSources={selection.setSourcesFor}
          />
        </section>
      </section>
      <SeriesInspector
        media={media}
        season={seasonName(season)}
        episodes={episodes}
        chosen={chosen}
        method={selection.method}
        onMethod={selection.setMethod}
        destination={selection.destination}
        onDestination={selection.setDestination}
        onClear={() => selection.select([])}
        onDownload={selection.openReview}
        onMonitor={() => onMonitor(media.id, undefined, season)}
      />
      <SeasonDialogs media={media} selection={selection} onMonitor={onMonitor} />
    </>
  );
}
