import type { ReactNode } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { ArrowLeft, Check, Monitor, Plus } from "./icons";
import { PhoneFacts } from "./phone-parts";
import { hashFor, navigate, routeParam, stepBackFor } from "./routing";
import { notify } from "./store";
import { TrailerButton } from "./title-inspector";
import { useTitleRule } from "./title-rule";
import { canEditWatchlist, toggleWatchlist, useTraktLists } from "./trakt-lists";
import type { Media } from "./types";

/** Discover as it was when this title was opened: the same tab, list or search results. */
function discoverHref() {
  const kept = ["tab", "q", "list"].flatMap((name) => {
    const value = routeParam(name);
    return value ? [[name, value] as const] : [];
  });
  return hashFor("discover", undefined, Object.fromEntries(kept));
}

function WatchlistButton({ media }: { media: Media }) {
  const listed = !!useTraktLists().watchlist?.ids.includes(media.id);
  if (!canEditWatchlist) return null;
  return (
    <button
      type="button"
      className="phone-cap phone-icon"
      aria-label={listed ? "Remove from watchlist" : "Add to watchlist"}
      onClick={() => {
        toggleWatchlist(media.id);
        notify(
          listed
            ? `${media.title} is off the demo watchlist.`
            : `${media.title} is on the demo watchlist.`,
        );
      }}
    >
      {listed ? <Check size={18} /> : <Plus size={18} />}
    </button>
  );
}

/** The action bar's Monitor key: it creates a monitor, or opens the one the title already has. */
export function PhoneMonitorButton({ media, onMonitor }: { media: Media; onMonitor: () => void }) {
  const rule = useTitleRule(media);
  return (
    <button
      type="button"
      className={`phone-cap phone-bar-monitor ${rule ? "monitored" : ""}`}
      aria-label={rule ? `Open the monitor for ${media.title}` : `Monitor ${media.title}`}
      onClick={() => (rule ? navigate("monitoring", rule.id) : onMonitor())}
    >
      <Monitor size={18} weight={rule ? "fill" : undefined} />
      Monitor
    </button>
  );
}

/**
 * A title's own page on the phone: artwork behind the top bar, what the title is, then
 * `children`. `actions` go in the floating bar that takes the place of the dock.
 */
export function PhoneTitlePage({
  media,
  length,
  actions,
  children,
}: {
  media: Media;
  /** Running time, or the season count of a series. */
  length: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="page phone-title">
      <div className="phone-title-art">
        <TitleArt key={media.id} media={media} />
      </div>
      <header className="phone-top over">
        <a
          className="phone-cap phone-back"
          aria-label="Back to Discover"
          href={discoverHref()}
          onClick={(event) => stepBackFor(event, "discover")}
        >
          <ArrowLeft size={18} />
          Discover
        </a>
        <div className="phone-top-actions">
          <TrailerButton media={media} />
          <WatchlistButton media={media} />
        </div>
      </header>
      <div className="phone-title-info">
        <TitleMark media={media} />
        <PhoneFacts media={media} length={length} />
        {media.description && <p className="phone-title-text">{media.description}</p>}
      </div>
      {children}
      <div className="phone-bar">{actions}</div>
    </section>
  );
}
