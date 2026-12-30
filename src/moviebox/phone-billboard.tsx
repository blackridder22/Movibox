import { useState, type ReactNode } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { Download, Info, List, Monitor } from "./icons";
import { Presence } from "./motion";
import { providerName } from "./navigation";
import { useSwipe } from "./phone";
import { readyLine } from "./phone-labels";
import { PhoneFacts } from "./phone-parts";
import { PhoneTopBar } from "./phone-shell";
import { heightLabel } from "./source-rows";
import { useSlice } from "./store";
import { useFullTitle } from "./title-detail";
import { PrepareConfirm, useSourceDownload } from "./title-download";
import { runtimeLabel } from "./titles";
import type { Media } from "./types";

/** A featured title and its place in the list it comes from. */
export type Slide = { media: Media; rank: number };

type SlideActions = { onOpen: (media: Media) => void; onMonitor: (id: string) => void };

function SlideBody({
  media,
  mark,
  status,
  main,
  onOpen,
  onMonitor,
}: SlideActions & {
  media: Media;
  mark?: string;
  status?: { tone: string; text: string };
  main: ReactNode;
}) {
  return (
    <>
      <TitleMark media={media} />
      <PhoneFacts media={media} length={runtimeLabel(media.runtime)} mark={mark} />
      {media.description && <p className="phone-bill-text">{media.description}</p>}
      {status && (
        <p className={`phone-ready phone-mono ${status.tone}`} role="status">
          <i className={`phone-dot ${status.tone}`} />
          {status.text}
        </p>
      )}
      <div className="phone-bill-actions">
        {main}
        <button type="button" className="phone-cap" onClick={() => onMonitor(media.id)}>
          <Monitor size={18} />
          Monitor
        </button>
        <button
          type="button"
          className="phone-cap phone-bill-info"
          aria-label={`More about ${media.title}`}
          onClick={() => onOpen(media)}
        >
          <Info size={20} />
        </button>
      </div>
    </>
  );
}

/** A movie on the billboard: its sources are searched so it can be downloaded from here. */
function MovieSlide({ media, ...actions }: SlideActions & { media: Media }) {
  const download = useSourceDownload(media);
  const provider = providerName(useSlice("preferences"));
  const { release, ready, busy, search, connected, problem } = download;
  const status = readyLine({ release, loading: search.loading, connected, problem, provider });
  // With nothing to download the button leads to the title page, which says why and what to do.
  const stuck = !search.loading && (!release || release.blocked);
  return (
    <>
      <SlideBody
        media={media}
        mark={release && heightLabel(release.height)}
        status={status}
        main={
          stuck ? (
            <button
              type="button"
              className="phone-cap lime phone-bill-main"
              onClick={() => actions.onOpen(media)}
            >
              <List size={18} />
              View sources
            </button>
          ) : (
            <button
              type="button"
              className="phone-cap lime phone-bill-main"
              disabled={!ready || busy}
              aria-busy={busy || undefined}
              onClick={download.start}
            >
              <Download size={18} />
              Download now
            </button>
          )
        }
        {...actions}
      />
      <Presence>
        {download.confirm && <PrepareConfirm key="Confirm" download={download} />}
      </Presence>
    </>
  );
}

function SlideContent({ media: listed, ...actions }: SlideActions & { media: Media }) {
  const { media, ready, error } = useFullTitle(listed);
  if (media.kind === "movie" && ready) return <MovieSlide media={media} {...actions} />;
  const series = media.kind === "series";
  return (
    <SlideBody
      media={media}
      status={series || error ? undefined : { tone: "idle", text: "Looking for sources…" }}
      main={
        <button
          type="button"
          className="phone-cap lime phone-bill-main"
          onClick={() => actions.onOpen(media)}
        >
          <List size={18} />
          {series ? "Episodes" : "View sources"}
        </button>
      }
      {...actions}
    />
  );
}

/** The full-bleed top of the phone's Discover. Swipe it, or press the pager, for the next title. */
export function PhoneBillboard({
  slides,
  ranked,
  onSearch,
  ...actions
}: SlideActions & {
  slides: Slide[];
  /** The slides come from this week's lists, so their rank means something. */
  ranked: boolean;
  onSearch: () => void;
}) {
  const [index, setIndex] = useState(0);
  const at = Math.min(index, slides.length - 1);
  const { media, rank } = slides[at]!;
  const step = (by: number) => setIndex((at + by + slides.length) % slides.length);
  const swipe = useSwipe(step);
  const list = media.kind === "movie" ? "Movies" : "Series";
  return (
    <section className="phone-bill" aria-label={`Featured: ${media.title}`} {...swipe}>
      <TitleArt key={media.id} media={media} />
      <PhoneTopBar over account onSearch={onSearch} />
      <div className="phone-bill-body">
        <div className="phone-bill-rank">
          <span className="phone-chip phone-mono">{ranked ? "Top 10" : "Popular"}</span>
          <strong>{ranked ? `#${rank} in ${list} this week` : `Popular in ${list}`}</strong>
          {slides.length > 1 && (
            <button
              type="button"
              className="phone-pager"
              aria-label={`Next featured title. Showing ${at + 1} of ${slides.length}`}
              onClick={() => step(1)}
            >
              {slides.map((slide, position) => (
                <i key={slide.media.id} className={position === at ? "on" : ""} />
              ))}
            </button>
          )}
        </div>
        <div className="phone-bill-title swap" key={media.id}>
          <SlideContent media={media} {...actions} />
        </div>
      </div>
    </section>
  );
}
