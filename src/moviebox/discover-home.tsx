import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronLeft, ChevronRight, Monitor } from "./icons";
import { TitleArt, TitleMark } from "./artwork";
import { useFeed, type FeedKind, type FeedList } from "./feeds";
import { mediaById } from "./model";
import { hasUpgrade, ruleGroup, ruleState } from "./monitoring-rules";
import { ruleScope } from "./monitoring-scope";
import { PosterCard, PosterSkeletons } from "./poster-grid";
import { useSlice } from "./store";
import { TitleMeta } from "./title-details";
import { useCatalogSettings } from "./titles";
import { ContinueShelf, WatchlistShelf } from "./trakt-shelves";
import { Button, Empty, IconButton } from "./ui";
import { upgradeLabel } from "./upgrades";
import type { Media, Rule } from "./types";

type Open = (media: Media) => void;
type Shared = { selected?: string; owned: Set<string>; onOpen: Open };

function Hero({
  slides,
  label,
  onOpen,
  onMonitor,
}: {
  slides: Media[];
  label: string;
  onOpen: Open;
  onMonitor: (id: string) => void;
}) {
  const [index, setIndex] = useState(0);
  const media = slides[Math.min(index, slides.length - 1)]!;
  return (
    <section className="hero enter" aria-label={`Featured: ${media.title}`}>
      <TitleArt key={media.id} media={media} />
      <div className="hero-copy swap" key={`${media.id}-copy`}>
        <div className="row">
          <span className="tag tag-primary">
            <i className="dot" />
            {label}
          </span>
          <span className="tag tag-dark">{media.kind === "movie" ? "Movie" : "Series"}</span>
        </div>
        <TitleMark media={media} />
        <TitleMeta media={media} />
        {media.description && <p className="hero-blurb">{media.description}</p>}
        <div className="hero-actions">
          <Button variant="primary" className="button-lg" onClick={() => onOpen(media)}>
            {media.kind === "movie" ? "View sources" : "Choose episodes"}
            <ChevronRight size={16} />
          </Button>
          <Button className="button-lg" onClick={() => onMonitor(media.id)}>
            <Monitor size={16} />
            Monitor
          </Button>
        </div>
      </div>
      <img className="hero-poster" src={media.poster} alt="" />
      {slides.length > 1 && (
        <div className="hero-pager" role="group" aria-label="Featured titles">
          {slides.map((slide, i) => (
            <button
              key={slide.id}
              className={i === index ? "on" : ""}
              aria-label={`Show ${slide.title}`}
              aria-current={i === index}
              onClick={() => setIndex(i)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function Shelf({
  title,
  note,
  index,
  action = "See all",
  shelf,
  tools,
  onSeeAll,
  children,
}: {
  title: string;
  note?: string;
  index: number;
  action?: string;
  shelf?: RefObject<HTMLElement | null>;
  /** Extra controls placed before "See all". */
  tools?: ReactNode;
  onSeeAll?: () => void;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const scroll = (direction: number) =>
    row.current?.scrollBy({ left: direction * row.current.clientWidth * 0.85, behavior: "smooth" });
  return (
    <section className="shelf enter" ref={shelf} style={{ "--i": index } as CSSProperties}>
      <div className="shelf-header">
        <h2>{title}</h2>
        {note && <span className="shelf-note">{note}</span>}
        <span className="spacer" />
        {tools}
        {onSeeAll && (
          <Button variant="ghost" onClick={onSeeAll}>
            {action}
            <ChevronRight size={13} />
          </Button>
        )}
        <IconButton label={`Scroll ${title} back`} onClick={() => scroll(-1)}>
          <ChevronLeft size={15} />
        </IconButton>
        <IconButton label={`Scroll ${title} forward`} onClick={() => scroll(1)}>
          <ChevronRight size={15} />
        </IconButton>
      </div>
      <div className="shelf-row" ref={row}>
        {children}
      </div>
    </section>
  );
}

const cards = (items: Media[], { selected, owned, onOpen }: Shared) =>
  items.map((item) => (
    <PosterCard
      key={item.id}
      media={item}
      selected={item.id === selected}
      owned={owned.has(item.id)}
      onOpen={onOpen}
    />
  ));

// A shelf asks for its titles only once it is about to scroll into view.
export function FeedShelf({
  kind,
  list,
  title,
  note,
  index,
  onList,
  ...shared
}: Shared & {
  kind: FeedKind;
  list: FeedList;
  title: string;
  note?: string;
  index: number;
  onList: (kind: FeedKind, list: FeedList) => void;
}) {
  const shelf = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const settings = useCatalogSettings();
  const feed = useFeed(kind, list, undefined, { enabled: near, settings });
  useEffect(() => {
    const element = shelf.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setNear(true);
        observer.disconnect();
      },
      { root: element.closest(".page"), rootMargin: "320px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Cards mount only once the shelf is near, even when its titles are already cached.
  const items = near ? feed.items : [];
  // A list TMDB has nothing for (or could not load) leaves no empty row behind.
  if (near && !feed.loading && !items.length) return null;
  return (
    <Shelf
      title={title}
      note={note}
      index={index}
      shelf={shelf}
      onSeeAll={() => onList(kind, list)}
    >
      {items.length ? (
        cards(items, shared)
      ) : (
        <div className="shelf-placeholder" aria-busy={near} aria-label={`Loading ${title}`}>
          {near && <PosterSkeletons count={8} />}
        </div>
      )}
    </Shelf>
  );
}

/** What a series monitor covers, short enough for the tag on its artwork. */
function monitorScope(rule: Rule) {
  const { scope, season } = ruleScope(rule);
  return scope === "season"
    ? `Season ${season}`
    : scope === "new"
      ? "New episodes"
      : "All episodes";
}

export function MonitorShelf({
  index,
  selected,
  onOpen,
  onMonitoring,
}: {
  index: number;
  selected?: string;
  onOpen: Open;
  onMonitoring: () => void;
}) {
  const rules = useSlice("rules");
  const monitored = [...new Map(rules.map((rule) => [rule.mediaId, rule])).values()];
  if (!monitored.length) return null;
  return (
    <Shelf
      title="From your monitors"
      note="Titles MoviBox is watching for you"
      action="Monitoring"
      index={index}
      onSeeAll={onMonitoring}
    >
      {monitored.map((rule) => {
        const media = mediaById(rule.mediaId);
        return (
          <button
            key={rule.id}
            className={`wide-card ${media.id === selected ? "selected" : ""}`}
            aria-label={`View ${media.title}`}
            onClick={() => onOpen(media)}
          >
            <span className="wide-wrap">
              <TitleArt media={media} size="w300" />
              <span className="tag tag-dark">
                {media.kind === "series" ? monitorScope(rule) : "Movie"}
              </span>
            </span>
            <span className="poster-title">{media.title}</span>
            <small>
              <i className={`dot ${ruleState(rule, !!rule.running).dot ?? "idle"}`} />
              {hasUpgrade(rule) && ruleGroup(rule) !== "needs"
                ? "Upgrade found"
                : `${rule.upgrade ? upgradeLabel(rule) : rule.quality.split(" · ")[0]} · ${ruleState(rule, !!rule.running).label}`}
            </small>
          </button>
        );
      })}
    </Shelf>
  );
}

function HomeSkeleton() {
  return (
    <div className="discover-home" aria-label="Loading titles" aria-busy="true">
      <div className="skeleton hero" />
      <div className="shelf-row">
        <PosterSkeletons count={8} />
      </div>
    </div>
  );
}

type HomeProps = Shared & {
  loading?: boolean;
  onMonitor: (id: string) => void;
  onList: (kind: FeedKind, list: FeedList) => void;
  onMonitoring: () => void;
};

/** Discover on TMDB: a featured carousel, then shelves that load as they are reached. */
export function FeedHome({ loading, onMonitor, onList, onMonitoring, ...shared }: HomeProps) {
  const settings = useCatalogSettings();
  const movies = useFeed("movie", "trending", undefined, { logos: 3, settings });
  const series = useFeed("series", "trending", undefined, { logos: 2, settings });
  const slides = useMemo(
    () =>
      [movies.items[0], series.items[0], movies.items[1], series.items[1], movies.items[2]].filter(
        (item): item is Media => !!item,
      ),
    [movies.items, series.items],
  );
  if (loading || (!slides.length && (movies.loading || series.loading))) return <HomeSkeleton />;
  if (!slides.length)
    return (
      <Empty
        title="Couldn't load Discover"
        description={movies.error || series.error || "TMDB returned no titles."}
      >
        <Button
          onClick={() => {
            movies.retry();
            series.retry();
          }}
        >
          Retry
        </Button>
      </Empty>
    );
  const feed = { ...shared, onList };
  return (
    <div className="discover-home">
      <Hero
        slides={slides}
        label="Trending this week"
        onOpen={shared.onOpen}
        onMonitor={onMonitor}
      />
      <ContinueShelf index={1} selected={shared.selected} onOpen={shared.onOpen} />
      {movies.items.length > 0 && (
        <Shelf
          title="Trending movies"
          note="This week"
          index={1}
          onSeeAll={() => onList("movie", "trending")}
        >
          {cards(movies.items, shared)}
        </Shelf>
      )}
      {series.items.length > 0 && (
        <Shelf
          title="Trending series"
          note="This week"
          index={2}
          onSeeAll={() => onList("series", "trending")}
        >
          {cards(series.items, shared)}
        </Shelf>
      )}
      <WatchlistShelf index={3} {...shared} />
      <MonitorShelf
        index={3}
        selected={shared.selected}
        onOpen={shared.onOpen}
        onMonitoring={onMonitoring}
      />
      <FeedShelf {...feed} kind="movie" list="now_playing" title="In cinemas now" index={4} />
      <FeedShelf {...feed} kind="series" list="popular" title="Popular series" index={5} />
      <FeedShelf {...feed} kind="movie" list="top_rated" title="Top rated movies" index={5} />
      <FeedShelf {...feed} kind="movie" list="upcoming" title="Coming soon" index={5} />
      <FeedShelf
        {...feed}
        kind="series"
        list="on_the_air"
        title="On the air"
        note="New episodes this week"
        index={5}
      />
      <FeedShelf {...feed} kind="series" list="top_rated" title="Top rated series" index={5} />
    </div>
  );
}

/** Discover on Stremio add-on catalogs, which only offer one popular list per type. */
export function CatalogHome({
  movies,
  series,
  loading,
  onMonitor,
  onList,
  onMonitoring,
  onConnect,
  ...shared
}: HomeProps & { movies: Media[]; series: Media[]; onConnect: () => void }) {
  const featured = movies[0] ?? series[0];
  if (loading) return <HomeSkeleton />;
  return (
    <div className="discover-home">
      {featured && (
        <Hero
          slides={[featured]}
          label="Popular now"
          onOpen={shared.onOpen}
          onMonitor={onMonitor}
        />
      )}
      <ContinueShelf index={1} selected={shared.selected} onOpen={shared.onOpen} />
      {movies.length > 1 && (
        <Shelf title="Popular movies" index={1} onSeeAll={() => onList("movie", "popular")}>
          {cards(movies.slice(1, 21), shared)}
        </Shelf>
      )}
      {series.length > 0 && (
        <Shelf title="Popular series" index={2} onSeeAll={() => onList("series", "popular")}>
          {cards(series.slice(0, 20), shared)}
        </Shelf>
      )}
      <WatchlistShelf index={3} {...shared} />
      <MonitorShelf
        index={3}
        selected={shared.selected}
        onOpen={shared.onOpen}
        onMonitoring={onMonitoring}
      />
      <div className="connect-card enter" style={{ "--i": 4 } as CSSProperties}>
        <div>
          <strong>Get the full Discover</strong>
          <p>
            Connect a free TMDB account for trending titles, what is in cinemas and coming soon,
            genre and year filters, cast, and trailers.
          </p>
        </div>
        <Button onClick={onConnect}>Connect TMDB</Button>
      </div>
    </div>
  );
}
