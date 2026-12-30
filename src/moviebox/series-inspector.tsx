import { native } from "./backend";
import { handheld } from "./device";
import { ChevronRight, Download, Monitor } from "./icons";
import { countLabel } from "./library-files";
import { navigate } from "./routing";
import { previewEpisodeSize } from "./season-selection";
import type { Episode } from "./series-episodes";
import { previewAddons, sourceSetup } from "./source-setup";
import { Details, InspectorHead, KeyRow, PickList, SectionHead } from "./stage";
import { useSlice } from "./store";
import { ActionGroup, Banner, Button, FolderChoice, Tabs } from "./ui";
import type { Media } from "./types";

const methods = ["Season pack", "Individual episodes"];

/** The download pane of a series page: what is selected, how to fetch it, where it goes. */
export function SeriesInspector({
  media,
  season,
  episodes,
  chosen,
  method,
  onMethod,
  destination,
  onDestination,
  onClear,
  onDownload,
  onMonitor,
}: {
  media: Media;
  season: string;
  episodes: Episode[];
  chosen: number[];
  method: string;
  onMethod: (method: string) => void;
  destination: string;
  onDestination: (destination: string) => void;
  onClear: () => void;
  onDownload: () => void;
  onMonitor: () => void;
}) {
  const preferences = useSlice("preferences");
  const indexers = useSlice("indexers");
  const setup = sourceSetup(
    native ? preferences : { addons: previewAddons(preferences.addons) },
    indexers,
  );
  const picks = episodes.filter((item) => chosen.includes(item.episode));
  return (
    <aside className="drawer drawer-bare season-summary series-pane" aria-label="Download summary">
      <InspectorHead title="Download">
        <span className={`tag ${chosen.length ? "tag-primary" : ""}`}>
          {chosen.length ? `${chosen.length} selected` : "Nothing selected"}
        </span>
      </InspectorHead>
      <div className="inspector-scroll">
        <div className="drawer-content inspector-body swap">
          <div className="season-summary-title">
            <img src={media.poster} alt="" />
            <div>
              <h2>{media.title}</h2>
              <p>
                {season} · {chosen.length} of {countLabel(episodes.length, "episode")}
              </p>
            </div>
          </div>
          <SectionHead>Download method</SectionHead>
          <Tabs
            segmented
            value={method}
            onChange={onMethod}
            items={methods.map((value) => ({ value, label: value }))}
          />
          <SectionHead
            note={<button onClick={() => navigate("settings", "Downloads")}>Change</button>}
          >
            MoviBox looks for
          </SectionHead>
          <Details
            rows={[
              ["Quality", preferences.quality],
              ["Audio", preferences.language],
            ]}
          />
          <small>
            The best match from your sources is picked for each episode. To pick a release yourself,
            use Sources beside an episode.
          </small>
          {setup === "none" && (
            <Banner title="No source set up" tone="warning">
              <p>MoviBox searches the add-ons and indexers you add. Add one in Settings.</p>
              <ActionGroup align="start">
                <Button onClick={() => navigate("settings", "Sources & add-ons")}>
                  Add a source
                </Button>
              </ActionGroup>
            </Banner>
          )}
          <SectionHead
            note={picks.length > 0 ? <button onClick={onClear}>Clear</button> : undefined}
          >
            Selected
          </SectionHead>
          {picks.length > 0 ? (
            <PickList
              items={picks.map((item) => ({
                key: String(item.episode),
                label: `E${item.episode} · ${item.title}`,
                value: native ? undefined : `${previewEpisodeSize} GB`,
              }))}
            />
          ) : (
            <small>Choose the episodes to download from the list.</small>
          )}
          <div className="series-total">
            Total
            <span className={native ? "" : "mono"}>
              {native
                ? "Shown after matching"
                : `${(chosen.length * previewEpisodeSize).toFixed(1)} GB`}
            </span>
          </div>
          {!handheld && <FolderChoice value={destination} onChange={onDestination} />}
          <KeyRow
            icon={<Monitor size={16} />}
            trailing={<ChevronRight size={14} />}
            onClick={onMonitor}
          >
            Monitor this season
          </KeyRow>
          <Banner title="Review before downloading" tone="success">
            {native
              ? "Nothing is downloaded yet. MoviBox searches first and shows what it found for each episode."
              : "Existing files are skipped. Missing pack files are checked individually."}
          </Banner>
          <small>
            Source sizes and library status are shown before anything enters your queue.
          </small>
        </div>
      </div>
      <div className="inspector-hint">
        <kbd>Space</kbd>
        Toggle episode
        <kbd>A</kbd>
        Select all
      </div>
      <div className="inspector-foot">
        <Button
          variant="primary"
          className="button-lg"
          disabled={!chosen.length}
          onClick={onDownload}
        >
          <Download size={16} />
          {native ? "Find sources for" : "Download"} {countLabel(chosen.length, "episode")}
          <kbd className="key-ink">Enter</kbd>
        </Button>
      </div>
    </aside>
  );
}
