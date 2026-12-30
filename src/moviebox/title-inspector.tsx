import { TitleArt, TitleMark } from "./artwork";
import { openExternal } from "./backend";
import { handheld } from "./device";
import { Download, Maximize2, Play, X } from "./icons";
import { MonitorButton } from "./monitoring-entry";
import { Presence } from "./motion";
import { SearchNotes, SourceCard, SourceList, SourceStatus, SourceWarnings } from "./source-list";
import { notify } from "./store";
import { TitleMeta } from "./title-details";
import { PrepareConfirm, useSourceDownload, useTitleKeys } from "./title-download";
import { Button, FolderChoice } from "./ui";
import type { Media } from "./types";

const collapsedSources = 5;

export function Credits({ media }: { media: Media }) {
  if (!media.director && !media.cast?.length) return null;
  return (
    <dl className="credits">
      {media.director && (
        <div>
          <dt>{media.kind === "series" ? "Creator" : "Director"}</dt>
          <dd>{media.director}</dd>
        </div>
      )}
      {!!media.cast?.length && (
        <div>
          <dt>Cast</dt>
          <dd>{media.cast.join(", ")}</dd>
        </div>
      )}
    </dl>
  );
}

export function TrailerButton({ media }: { media: Media }) {
  if (!media.trailer) return null;
  return (
    <Button
      variant="ghost"
      onClick={() =>
        void openExternal(media.trailer!).catch(() => notify("The trailer could not open."))
      }
    >
      <Play size={14} />
      Trailer
    </Button>
  );
}

/** The right-hand pane for a movie picked in Discover: what it is, its sources, download. */
export function MovieInspector({
  media,
  onMonitor,
  onClose,
  onExpand,
}: {
  media: Media;
  onMonitor: (id: string) => void;
  onClose: () => void;
  onExpand: () => void;
}) {
  const download = useSourceDownload(media);
  const { rows, release, search } = download;
  useTitleKeys({ O: onExpand, M: () => onMonitor(media.id), Enter: download.start });
  return (
    <>
      <div className="inspector-scroll">
        <div className="inspector-art-frame">
          <TitleArt key={media.id} media={media} className="inspector-art" size="w780" />
          <TitleMark media={media} className="inspector-title" />
          <div className="inspector-art-actions">
            <button className="glass-button" aria-label="Open the full page" onClick={onExpand}>
              <Maximize2 size={14} />
            </button>
            <button className="glass-button" aria-label="Close title details" onClick={onClose}>
              <X size={14} />
            </button>
          </div>
        </div>
        <div className="drawer-content inspector-body swap">
          <TitleMeta media={media} />
          <p className="drawer-description">
            {media.description ||
              `${media.title}, a ${media.year.slice(0, 4)} ${media.genre.toLowerCase()} ${media.kind}. Choose your source and save it to your own library.`}
          </p>
          <Credits media={media} />
          <div className="section-head">
            {release?.best ? "Best match" : "Chosen source"}
            <span>
              {search.loading
                ? "Searching…"
                : rows.length
                  ? `${rows.length} ${search.asking ? "so far" : "found"}`
                  : ""}
            </span>
          </div>
          <SourceStatus download={download} onMonitor={() => onMonitor(media.id)} />
          <SourceWarnings download={download} />
          {!search.loading && release && <SourceCard row={release} />}
          {!search.loading && rows.length > 1 && (
            <>
              <div className="section-head">All sources</div>
              <SourceList
                rows={rows}
                chosen={release?.id}
                onChoose={download.choose}
                limit={collapsedSources}
              />
            </>
          )}
          {!search.loading && search.report && <SearchNotes report={search.report} />}
          {!handheld && (
            <FolderChoice value={download.destination} onChange={download.setDestination} />
          )}
        </div>
      </div>
      <div className="inspector-hint">
        <kbd>O</kbd>
        Open page
        <kbd>M</kbd>
        Monitor
      </div>
      <div className="inspector-foot">
        <Button
          variant="primary"
          className="button-lg"
          disabled={!download.ready}
          busy={download.busy}
          onClick={download.start}
        >
          <Download size={16} />
          Download
          {release?.size ? (
            <span className="mono button-detail">{release.size.toFixed(1)} GB</span>
          ) : null}
          <kbd className="key-ink">Enter</kbd>
        </Button>
        <MonitorButton media={media} onMonitor={onMonitor} />
      </div>
      <Presence>
        {download.confirm && <PrepareConfirm key="Confirm" download={download} />}
      </Presence>
    </>
  );
}
