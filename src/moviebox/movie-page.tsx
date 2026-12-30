import { useMemo, type CSSProperties } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { native } from "./backend";
import { Shelf } from "./discover-home";
import { useFeed } from "./feeds";
import { ChevronRight, Download, Monitor } from "./icons";
import { Presence } from "./motion";
import { PosterCard } from "./poster-grid";
import { navigate } from "./routing";
import { SearchNotes, SourceCard, SourceList, SourceStatus, SourceWarnings } from "./source-list";
import { HistoryButtons, TitleMeta } from "./title-details";
import { PrepareConfirm, useSourceDownload, useTitleKeys } from "./title-download";
import { Credits, TrailerButton } from "./title-inspector";
import { runtimeLabel, useCatalogSettings, useTmdbCatalog } from "./titles";
import { Button, Field, FolderChoice } from "./ui";
import type { Media } from "./types";

const qualities: [label: string, height: number][] = [
  ["4K", 2160],
  ["1080p", 1080],
  ["720p", 720],
];
const openTitle = (item: Media) =>
  navigate("discover", item.id, item.kind === "movie" ? { view: "page" } : undefined);

/** A movie's own page: every source in one list, the download summary beside it. */
export function MoviePage({ media, onMonitor }: { media: Media; onMonitor: (id: string) => void }) {
  const download = useSourceDownload(media);
  const { rows, release, search } = download;
  const tmdb = useTmdbCatalog();
  const settings = useCatalogSettings();
  const similar = useFeed("movie", "similar", media.tmdbId ? { id: media.tmdbId } : undefined, {
    enabled: !native || (tmdb && !!media.tmdbId),
    settings,
  });
  const related = useMemo(
    () => similar.items.filter((item) => item.id !== media.id).slice(0, 20),
    [media.id, similar.items],
  );
  const available = qualities.filter(([, height]) => rows.some((row) => row.height === height));
  const ready = rows.filter((row) => row.state === "ready" || row.state === "direct").length;
  useTitleKeys({ M: () => onMonitor(media.id), Enter: download.start });
  return (
    <>
      <section className="page title-page">
        <header className="stage-bar">
          <HistoryButtons />
          <nav className="crumbs" aria-label="Breadcrumb">
            <a href="#/discover">Discover</a>
            <ChevronRight size={13} />
            <span aria-current="page">{media.title}</span>
          </nav>
          <span className="spacer" />
          <TrailerButton media={media} />
          <Button variant="ghost" onClick={() => onMonitor(media.id)}>
            <Monitor size={15} />
            Monitor
          </Button>
        </header>
        <div className="title-hero enter">
          <TitleArt key={media.id} media={media} />
          <img className="title-hero-poster" src={media.poster} alt="" />
          <div className="title-hero-copy">
            <TitleMark media={media} />
            <TitleMeta media={media} />
            {media.description && <p className="hero-blurb">{media.description}</p>}
            {rows.length > 0 && (
              <div className="row">
                {ready > 0 && (
                  <span className="tag tag-primary">
                    <i className="dot" />
                    {ready} ready to download
                  </span>
                )}
                {available.map(([label]) => (
                  <span className="tag tag-dark" key={label}>
                    {label}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        <Credits media={media} />
        <section className="title-section enter" style={{ "--i": 1 } as CSSProperties}>
          <div className="section-bar">
            <h2>Sources</h2>
            <span>
              {search.loading
                ? "Searching…"
                : `${rows.length} ${search.asking ? "so far" : "found"}${ready ? ` · ${ready} ready` : ""}`}
            </span>
          </div>
          <SourceStatus download={download} onMonitor={() => onMonitor(media.id)} />
          <SourceWarnings download={download} />
          {!search.loading && rows.length > 0 && (
            <SourceList rows={rows} chosen={release?.id} onChoose={download.choose} />
          )}
          {!search.loading && search.report && <SearchNotes report={search.report} />}
        </section>
        {related.length > 0 && (
          <Shelf title="More like this" index={2}>
            {related.map((item) => (
              <PosterCard key={item.id} media={item} onOpen={openTitle} />
            ))}
          </Shelf>
        )}
      </section>
      <aside className="drawer season-summary" aria-label="Download summary">
        <div className="drawer-content">
          <div className="section-bar">
            <h2>Download</h2>
            <span className="spacer" />
            {release && !release.blocked && !search.loading && (
              <span
                className={`tag ${release.state === "prepare" ? "tag-warning" : "tag-primary"}`}
              >
                <i className={`dot ${release.state === "prepare" ? "warning" : ""}`} />
                {release.state === "prepare" ? "Prepared first" : "Starts right away"}
              </span>
            )}
          </div>
          <div className="season-summary-title">
            <img src={media.poster} alt="" />
            <div>
              <h2>{media.title}</h2>
              <p>
                {[media.year, "Movie", runtimeLabel(media.runtime)].filter(Boolean).join(" · ")}
              </p>
            </div>
          </div>
          <div className="section-head">Source</div>
          {release && !search.loading ? (
            <SourceCard row={release} />
          ) : (
            <small>
              {search.loading ? "Searching your sources…" : "No source to download yet."}
            </small>
          )}
          <Field label="Save to">
            <FolderChoice value={download.destination} onChange={download.setDestination} />
          </Field>
          <div className="drawer-actions">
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
            <Button onClick={() => onMonitor(media.id)}>
              <Monitor size={15} />
              Monitor availability
            </Button>
          </div>
          <small>
            Not the release you want? Monitor the title and MoviBox checks for a better one on your
            schedule.
          </small>
        </div>
      </aside>
      <Presence>
        {download.confirm && <PrepareConfirm key="Confirm" download={download} />}
      </Presence>
    </>
  );
}
