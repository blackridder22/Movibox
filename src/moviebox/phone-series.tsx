import { native } from "./backend";
import { Check, Download } from "./icons";
import { countLabel } from "./library-files";
import { PhoneListHead, PhoneSaveRow } from "./phone-sources";
import { PhoneMonitorButton, PhoneTitlePage } from "./phone-title";
import { SeasonDialogs } from "./season-dialogs";
import { previewEpisodeSize, seasonName, useSeasonSelection } from "./season-selection";
import { EpisodeTable } from "./series-episodes";
import { useTitleKeys } from "./title-download";
import { Credits } from "./title-inspector";
import { Choice, Tabs } from "./ui";
import type { Media } from "./types";

const maxSeasonTabs = 3;
const methods = ["Season pack", "Individual episodes"];

/**
 * A series' page on the phone. The design draws only a movie, so this keeps that frame's parts
 * and lists the episodes of one season where a movie lists its sources.
 */
export function PhoneSeries({
  media,
  onMonitor,
}: {
  media: Media;
  onMonitor: (id: string, episodes?: number[], season?: number) => void;
}) {
  const selection = useSeasonSelection(media);
  const { season, seasons, regularSeasons, episodes, chosen, missing, allChosen } = selection;
  const names = seasons.map(seasonName);
  const pickSeason = (name: string) => selection.changeSeason(seasons[names.indexOf(name)]!);
  useTitleKeys({ A: () => selection.select(missing), Enter: selection.openReview });
  return (
    <>
      <PhoneTitlePage
        media={media}
        length={regularSeasons ? countLabel(regularSeasons, "season") : ""}
        actions={
          <>
            <button
              type="button"
              className="phone-cap lime phone-bar-main"
              aria-label={`${native ? "Find sources for" : "Download"} ${countLabel(chosen.length, "episode")}`}
              disabled={!chosen.length}
              onClick={selection.openReview}
            >
              <Download size={18} />
              {/* A phone has no room for "episodes" and the size, so the count stands alone. */}
              {native
                ? `Find ${countLabel(chosen.length, "episode")}`
                : `Download ${chosen.length || ""}`}
              {!native && chosen.length > 0 && (
                <span>{(chosen.length * previewEpisodeSize).toFixed(1)} GB</span>
              )}
            </button>
            <PhoneMonitorButton
              media={media}
              onMonitor={() => onMonitor(media.id, undefined, season)}
            />
          </>
        }
      >
        <section className="phone-sources" aria-label="Episodes">
          <PhoneListHead title="Episodes">
            {countLabel(episodes.length, "episode")}
            {" · "}
            <em>{chosen.length} selected</em>
          </PhoneListHead>
          {seasons.length <= maxSeasonTabs ? (
            <Tabs
              segmented
              value={seasonName(season)}
              onChange={pickSeason}
              items={names.map((name) => ({ value: name, label: name }))}
            />
          ) : (
            <Choice
              label="Season"
              value={seasonName(season)}
              options={names}
              onChange={pickSeason}
            />
          )}
          <button
            type="button"
            className="phone-select-missing"
            aria-pressed={allChosen}
            disabled={!missing.length}
            onClick={() => selection.select(allChosen ? [] : missing)}
          >
            {allChosen && <Check size={14} />}
            Select missing · {missing.length}
          </button>
          <EpisodeTable
            label={seasonName(season)}
            episodes={episodes}
            owned={selection.owned}
            chosen={chosen}
            jobs={selection.jobs}
            onToggle={selection.toggle}
            onSources={selection.setSourcesFor}
          />
          <PhoneListHead title="Download as">
            {native ? "Checked before download" : "Existing files skipped"}
          </PhoneListHead>
          <Tabs
            segmented
            value={selection.method}
            onChange={selection.setMethod}
            items={methods.map((value) => ({ value, label: value }))}
          />
          <PhoneSaveRow value={selection.destination} onChange={selection.setDestination} />
        </section>
        <div className="phone-title-more">
          <Credits media={media} />
        </div>
      </PhoneTitlePage>
      <SeasonDialogs media={media} selection={selection} onMonitor={onMonitor} />
    </>
  );
}
