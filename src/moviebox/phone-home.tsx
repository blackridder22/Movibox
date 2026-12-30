import { useMemo } from "react";
import { FeedShelf, MonitorShelf } from "./discover-home";
import { useFeed, type FeedKind, type FeedList } from "./feeds";
import { mediaById } from "./model";
import { providerName } from "./navigation";
import { PhoneBillboard, type Slide } from "./phone-billboard";
import { PhoneRankCard, PhoneRow, PhoneWideCard } from "./phone-parts";
import { PhoneTopBar } from "./phone-shell";
import { PosterCard } from "./poster-grid";
import { readyTitles } from "./ready-titles";
import { useSlice } from "./store";
import { useCatalogSettings } from "./titles";
import { ContinueShelf, WatchlistShelf } from "./trakt-shelves";
import { Button, Empty } from "./ui";
import type { Media } from "./types";

type HomeProps = {
  owned: Set<string>;
  onOpen: (media: Media) => void;
  onSearch: () => void;
  onMonitor: (id: string) => void;
  onList: (kind: FeedKind, list: FeedList) => void;
  onMonitoring: () => void;
};

const slidesOf = (movies: Media[], series: Media[]): Slide[] =>
  [
    { media: movies[0], rank: 1 },
    { media: series[0], rank: 1 },
    { media: movies[1], rank: 2 },
    { media: series[1], rank: 2 },
    { media: movies[2], rank: 3 },
  ].filter((slide): slide is Slide => !!slide.media);

export function PhoneHomeSkeleton({ onSearch }: { onSearch: () => void }) {
  return (
    <div aria-label="Loading titles" aria-busy="true">
      <div className="phone-bill">
        <div className="skeleton" />
        <PhoneTopBar over account onSearch={onSearch} />
      </div>
      <div className="phone-rail phone-rail-loading">
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    </div>
  );
}

function ReadyRow({ onOpen }: Pick<HomeProps, "onOpen">) {
  const provider = providerName(useSlice("preferences"));
  if (!readyTitles.length) return null;
  return (
    <PhoneRow
      title={`Ready on ${provider}`}
      note="Cached · instant"
      action={`Show more titles ready on ${provider}`}
    >
      {readyTitles.map(({ mediaId, season, quality }) => (
        <PhoneWideCard
          key={mediaId}
          media={mediaById(mediaId)}
          tag={season ? `S${season} · ${quality}` : quality}
          onOpen={onOpen}
        />
      ))}
    </PhoneRow>
  );
}

function PosterRow({
  title,
  items,
  owned,
  onOpen,
  onAll,
}: {
  title: string;
  items: Media[];
  owned: Set<string>;
  onOpen: (media: Media) => void;
  onAll: () => void;
}) {
  if (!items.length) return null;
  return (
    <PhoneRow title={title} action={`See all: ${title}`} onOpen={onAll}>
      {items.map((item) => (
        <PosterCard key={item.id} media={item} owned={owned.has(item.id)} onOpen={onOpen} />
      ))}
    </PhoneRow>
  );
}

/** The user's own rows: what they are watching, their watchlist and their monitors. */
function OwnShelves({ owned, onOpen, onMonitoring }: HomeProps) {
  return (
    <>
      <ContinueShelf index={0} onOpen={onOpen} />
      <WatchlistShelf index={0} owned={owned} onOpen={onOpen} />
      <MonitorShelf index={0} onOpen={onOpen} onMonitoring={onMonitoring} />
    </>
  );
}

/** Discover on TMDB: a billboard, what is ready, this week's top ten, then the other lists. */
export function PhoneFeedHome(props: HomeProps) {
  const { owned, onOpen, onSearch, onMonitor, onList } = props;
  const settings = useCatalogSettings();
  const movies = useFeed("movie", "trending", undefined, { logos: 3, settings });
  const series = useFeed("series", "trending", undefined, { logos: 2, settings });
  const slides = useMemo(() => slidesOf(movies.items, series.items), [movies.items, series.items]);
  if (!slides.length && (movies.loading || series.loading))
    return <PhoneHomeSkeleton onSearch={onSearch} />;
  if (!slides.length)
    return (
      <>
        <PhoneTopBar account onSearch={onSearch} />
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
      </>
    );
  const feed = { owned, onOpen, onList };
  return (
    <>
      <PhoneBillboard
        slides={slides}
        ranked
        onOpen={onOpen}
        onMonitor={onMonitor}
        onSearch={onSearch}
      />
      <ReadyRow onOpen={onOpen} />
      {movies.items.length > 0 && (
        <PhoneRow
          title="Top 10 movies this week"
          action="See all trending movies"
          onOpen={() => onList("movie", "trending")}
        >
          {movies.items.slice(0, 10).map((item, index) => (
            <PhoneRankCard key={item.id} media={item} rank={index + 1} onOpen={onOpen} />
          ))}
        </PhoneRow>
      )}
      <PosterRow
        title="Trending series"
        items={series.items}
        owned={owned}
        onOpen={onOpen}
        onAll={() => onList("series", "trending")}
      />
      <OwnShelves {...props} />
      <FeedShelf {...feed} kind="movie" list="now_playing" title="In cinemas now" index={0} />
      <FeedShelf {...feed} kind="series" list="popular" title="Popular series" index={0} />
      <FeedShelf {...feed} kind="movie" list="top_rated" title="Top rated movies" index={0} />
      <FeedShelf {...feed} kind="movie" list="upcoming" title="Coming soon" index={0} />
      <FeedShelf {...feed} kind="series" list="on_the_air" title="On the air" index={0} />
      <FeedShelf {...feed} kind="series" list="top_rated" title="Top rated series" index={0} />
    </>
  );
}

/** Discover on Stremio add-on catalogs, which offer one popular list per type and no ranking. */
export function PhoneCatalogHome({
  movies,
  series,
  onConnect,
  ...props
}: HomeProps & { movies: Media[]; series: Media[]; onConnect: () => void }) {
  const { owned, onOpen, onSearch, onMonitor, onList } = props;
  const slides = useMemo(() => slidesOf(movies, series), [movies, series]);
  return (
    <>
      {slides.length > 0 ? (
        <PhoneBillboard
          slides={slides}
          ranked={false}
          onOpen={onOpen}
          onMonitor={onMonitor}
          onSearch={onSearch}
        />
      ) : (
        <PhoneTopBar account onSearch={onSearch} />
      )}
      <ReadyRow onOpen={onOpen} />
      <PosterRow
        title="Popular movies"
        items={movies.slice(0, 20)}
        owned={owned}
        onOpen={onOpen}
        onAll={() => onList("movie", "popular")}
      />
      <PosterRow
        title="Popular series"
        items={series.slice(0, 20)}
        owned={owned}
        onOpen={onOpen}
        onAll={() => onList("series", "popular")}
      />
      <OwnShelves {...props} />
      <div className="connect-card">
        <div>
          <strong>Get the full Discover</strong>
          <p>
            Connect a free TMDB account for trending titles, what is in cinemas and coming soon,
            genre and year filters, cast, and trailers.
          </p>
        </div>
        <Button onClick={onConnect}>Connect TMDB</Button>
      </div>
    </>
  );
}
