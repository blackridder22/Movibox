import { Presence } from "./motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search, SlidersHorizontal, X } from "./icons";
import { backend, native } from "./backend";
import { CatalogHome, FeedHome } from "./discover-home";
import { feedLists, useFeed, useGenres, type FeedKind, type FeedList } from "./feeds";
import { catalog, registerMedia } from "./model";
import { MoviePage } from "./movie-page";
import { useKeptScroll, usePhone } from "./phone";
import { PhoneCatalogHome, PhoneFeedHome, PhoneHomeSkeleton } from "./phone-home";
import { PhoneMovie } from "./phone-movie";
import { PhoneSeries } from "./phone-series";
import { PhoneTopBar } from "./phone-shell";
import { PosterGrid, PosterSkeletons } from "./poster-grid";
import { navigate, replaceDetail, routeParam } from "./routing";
import { notify, recordRecentSearch, updateDemo, useSlice } from "./store";
import { Season } from "./series-page";
import { HistoryButtons } from "./title-details";
import { MovieInspector } from "./title-inspector";
import {
  matchesQuery,
  mergeTitles,
  ofKind,
  useCatalogSettings,
  useTitles,
  useTmdbCatalog,
} from "./titles";
import {
  ActionGroup,
  Banner,
  Button,
  Choice,
  Drawer,
  Empty,
  Field,
  Header,
  IconButton,
  Input,
  Popover,
  Tabs,
} from "./ui";
import type { Media } from "./types";

type Tab = "home" | "movie" | "series";
const tabs = [
  { value: "home", label: "For you" },
  { value: "movie", label: "Movies" },
  { value: "series", label: "Series" },
];
const sorts = ["Popular", "Newest", "Top rated", "Title A–Z"];
const ratings = ["Any rating", "6 or higher", "7 or higher", "8 or higher"];
const allGenres = "All genres";

export function Discover({
  detail,
  onMonitor,
  onSearch,
}: {
  detail?: string;
  onMonitor: (id: string, episodes?: number[], season?: number) => void;
  onSearch: () => void;
}) {
  const scenario = useSlice("scenario");
  const library = useSlice("library");
  const phone = usePhone();
  const tmdb = useTmdbCatalog();
  const settings = useCatalogSettings();
  const tabParam = routeParam("tab");
  const tab: Tab = tabParam === "movie" ? "movie" : tabParam === "series" ? "series" : "home";
  const kind: FeedKind = tab === "series" ? "series" : "movie";
  const query = (routeParam("q") ?? "").trim();
  const listParam = routeParam("list");
  const list = feedLists[kind].find((item) => item.value === listParam)?.value ?? "trending";
  const [sort, setSort] = useState(sorts[0]!);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [yearsOpen, setYearsOpen] = useState(false);
  const [genre, setGenre] = useState(allGenres);
  const [year, setYear] = useState("");
  const [untilYear, setUntilYear] = useState("");
  const [rating, setRating] = useState(ratings[0]!);
  const [page, setPage] = useState<HTMLElement | null>(null);
  const browsing = !query && tab === "home";
  // TMDB lists are filtered and sorted by TMDB; add-on catalogs and search results here.
  const feeding = tmdb && !query && tab !== "home";
  const minRating = rating === ratings[0] ? 0 : Number(rating.slice(0, 1));
  const genreList = useGenres(kind, settings, feeding);
  const genreId = genreList.find((item) => item.name === genre)?.id;
  const feedFilters = useMemo(
    () => ({
      ...(genreId ? { genre: genreId } : {}),
      ...(year.length === 4 ? { fromYear: year } : {}),
      ...(untilYear.length === 4 ? { untilYear } : {}),
      ...(minRating ? { minRating } : {}),
    }),
    [genreId, minRating, untilYear, year],
  );
  const feed = useFeed(kind, list, feedFilters, { enabled: feeding, settings });
  const { movies, series } = useTitles(query, !feeding && (!!query || !tmdb));
  const [fullMedia, setFullMedia] = useState<Media | undefined>();
  const [detailError, setDetailError] = useState({ id: "", message: "" });
  const [detailRevision, setDetailRevision] = useState(0);
  const cachedMedia = detail ? catalog.find((m) => m.id === detail) : undefined;
  const media =
    fullMedia?.id === detail
      ? fullMedia
      : cachedMedia?.id.startsWith("tmdb:")
        ? undefined
        : cachedMedia;
  const detailKind = cachedMedia?.kind;
  // The tab, list and search live in the route so Back, Forward and reopening a title keep them.
  const go = (next: { detail?: string; tab?: Tab; list?: string; view?: string }) =>
    navigate(
      "discover",
      next.detail,
      routeParams(next.tab ?? tab, query, "list" in next ? next.list : list, next.view),
    );
  useEffect(() => {
    if (!native || !detail || !detailKind) return;
    let canceled = false;
    void backend<Media>("detail", { id: detail, kind: detailKind })
      .then((item) => {
        if (!canceled) {
          registerMedia([item]);
          setFullMedia(item);
          if (item.id !== detail) replaceDetail("discover", item.id);
        }
      })
      .catch((e: Error) => {
        if (!canceled) setDetailError({ id: detail, message: e.message });
      });
    return () => {
      canceled = true;
    };
  }, [detail, detailKind, detailRevision]);
  const movieItems = useMemo(() => ofKind(movies.items, "movie"), [movies.items]);
  const seriesItems = useMemo(() => ofKind(series.items, "series"), [series.items]);
  const source = query ? undefined : tab === "series" ? series : movies;
  const pool = useMemo(
    () =>
      query
        ? mergeTitles(movieItems, seriesItems).filter((item) => matchesQuery(item, query))
        : tab === "series"
          ? seriesItems
          : movieItems,
    [movieItems, query, seriesItems, tab],
  );
  const sorted = useMemo(() => {
    const kept = pool.filter(
      (item) =>
        (genre === allGenres || item.genres.includes(genre)) &&
        (!year || +item.year.slice(0, 4) >= +year) &&
        (!untilYear || +item.year.slice(0, 4) <= +untilYear) &&
        item.rating >= minRating,
    );
    return sort === "Title A–Z"
      ? kept.sort((a, b) => a.title.localeCompare(b.title))
      : sort === "Newest"
        ? kept.sort((a, b) => b.year.localeCompare(a.year))
        : sort === "Top rated"
          ? kept.sort((a, b) => b.rating - a.rating)
          : kept;
  }, [genre, minRating, pool, sort, untilYear, year]);
  const preview = !native && scenario !== "normal" ? scenario : "";
  const items = feeding ? feed.items : sorted;
  const loading = native
    ? feeding
      ? feed.loading
      : source
        ? source.loading
        : movies.loading || series.loading
    : preview === "loading";
  const error = native
    ? feeding
      ? feed.items.length
        ? ""
        : feed.error
      : source
        ? source.error
        : movies.error && series.error
    : preview === "offline"
      ? "You're offline. Your downloads and library are still here."
      : "";
  const hasMore = feeding
    ? feed.hasMore
    : source
      ? source.hasMore
      : movies.hasMore || series.hasMore;
  const loadingMore = feeding
    ? feed.loadingMore
    : source
      ? source.loadingMore
      : movies.loadingMore || series.loadingMore;
  const warning = feeding ? "" : movies.warning || series.warning;
  const genres = useMemo(
    () =>
      feeding ? genreList.map((item) => item.name) : [...new Set(pool.flatMap((m) => m.genres))],
    [feeding, genreList, pool],
  );
  const years = year || untilYear;
  const activeFilters = [genre !== allGenres, Boolean(years), minRating > 0].filter(Boolean).length;
  const noun = query ? "titles" : tab === "series" ? "series" : "movies";
  const count = feeding
    ? `${feed.total.toLocaleString()} ${noun}`
    : `${sorted.length.toLocaleString()}${hasMore ? "+" : ""} ${noun}`;
  const owned = useMemo(
    () => new Set(library.filter((file) => !file.missing).map((file) => file.mediaId)),
    [library],
  );
  const open = useRef((_: Media) => {});
  useEffect(() => {
    open.current = (item) => {
      recordRecentSearch({ mediaId: item.id, title: item.title, kind: item.kind, query });
      go({ detail: item.id });
    };
  });
  const openMedia = useCallback((item: Media) => open.current(item), []);
  // Reaching the end of the grid appends the next page; there are no page buttons.
  const loadMore = () => {
    if (!native || !hasMore || loadingMore) return;
    if (feeding) feed.loadMore();
    else
      for (const titles of source ? [source] : [movies, series])
        if (titles.hasMore) titles.loadMore();
  };
  const retry = () => {
    if (!native) updateDemo((s) => ({ ...s, scenario: "normal" }));
    else if (feeding) feed.retry();
    else {
      movies.retry();
      series.retry();
    }
  };
  const reset = () => {
    setGenre(allGenres);
    setYear("");
    setUntilYear("");
    setRating(ratings[0]!);
  };
  const closeDetail = () => navigate("discover", undefined, routeParams(tab, query, list));
  const phoneHome = phone && browsing && !error && preview !== "empty";
  useKeptScroll(phoneHome && !detail ? page : null, "discover");
  if (media && phone) {
    const Title = media.kind === "series" ? PhoneSeries : PhoneMovie;
    return (
      <Title key={`${media.id}-${media.episodes.length}`} media={media} onMonitor={onMonitor} />
    );
  }
  if (media?.kind === "series")
    return (
      <Season key={`${media.id}-${media.episodes.length}`} media={media} onMonitor={onMonitor} />
    );
  if (media && routeParam("view") === "page")
    return <MoviePage key={media.id} media={media} onMonitor={onMonitor} />;
  if (native && detail?.startsWith("tmdb:") && !media)
    return (
      <>
        {phone && <PhoneTopBar onSearch={onSearch} />}
        <section className="page">
          <Header
            title={cachedMedia?.title ?? "Title details"}
            subtitle="Loading episode metadata from TMDB."
          />
          {detailError.id === detail ? (
            <Empty title="Couldn't load this title" description={detailError.message}>
              <ActionGroup>
                <Button onClick={() => navigate("discover")}>Back to Discover</Button>
                <Button
                  onClick={() => {
                    setDetailError({ id: "", message: "" });
                    setDetailRevision((v) => v + 1);
                  }}
                >
                  Retry
                </Button>
              </ActionGroup>
            </Empty>
          ) : (
            <Banner title="Loading title…">
              MoviBox is matching title and episode IDs before searching sources.{" "}
              <Button onClick={() => navigate("discover")}>Back to Discover</Button>
            </Banner>
          )}
        </section>
      </>
    );
  if (phoneHome) {
    const home = {
      owned,
      onOpen: openMedia,
      onSearch,
      onMonitor,
      onList: (next: FeedKind, nextList: FeedList) =>
        go({ tab: next, list: tmdb ? nextList : undefined }),
      onMonitoring: () => navigate("monitoring"),
    };
    return (
      <section className="page phone-home" ref={setPage}>
        {loading ? (
          <PhoneHomeSkeleton onSearch={onSearch} />
        ) : tmdb ? (
          <PhoneFeedHome {...home} />
        ) : (
          <PhoneCatalogHome
            {...home}
            movies={movieItems}
            series={seriesItems}
            onConnect={() => navigate("settings", "Catalog")}
          />
        )}
        {warning && (
          <Banner title="Catalog fallback" tone="warning">
            {warning}
          </Banner>
        )}
        {!native && loading && (
          <Button onClick={() => updateDemo((s) => ({ ...s, scenario: "normal" }))}>
            Finish demo loading
          </Button>
        )}
      </section>
    );
  }
  return (
    <>
      {phone && <PhoneTopBar onSearch={onSearch} />}
      <section className="page discover-page" ref={setPage}>
        <header className="stage-bar">
          <HistoryButtons />
          {query ? (
            <div className="results-title">
              <strong>Results for “{query}”</strong>
              <IconButton
                label="Clear search"
                onClick={() => {
                  navigate("discover", undefined, routeParams(tab, "", list));
                  notify("Search cleared.");
                }}
              >
                <X size={14} />
              </IconButton>
            </div>
          ) : (
            <Tabs
              segmented
              value={tab}
              onChange={(v) => go({ detail, tab: v as Tab, list: undefined })}
              items={tabs}
            />
          )}
          <span className="spacer" />
          {!browsing && (
            <>
              <Button
                variant="ghost"
                aria-pressed={filtersOpen}
                onClick={() => setFiltersOpen((v) => !v)}
              >
                <SlidersHorizontal size={15} />
                Filters
                {activeFilters > 0 && <b className="count live">{activeFilters}</b>}
              </Button>
              {feeding ? (
                <Choice
                  className="sort-choice"
                  label="List"
                  value={feedLists[kind].find((item) => item.value === list)!.label}
                  options={feedLists[kind].map((item) => item.label)}
                  onChange={(label) =>
                    go({
                      detail,
                      list: feedLists[kind].find((item) => item.label === label)!.value,
                    })
                  }
                />
              ) : (
                <Choice
                  className="sort-choice"
                  label="Sort titles"
                  value={sort}
                  displayValue={query && sort === sorts[0] ? "Best match" : undefined}
                  options={sorts}
                  onChange={setSort}
                />
              )}
            </>
          )}
          <IconButton label="Search movies and series" onClick={onSearch}>
            <Search size={16} />
          </IconButton>
        </header>
        {warning && (
          <Banner title="Catalog fallback" tone="warning">
            {warning}
          </Banner>
        )}
        {!browsing && filtersOpen && (
          <div className="filter-bar" role="group" aria-label="Filters">
            <Choice
              className={`chip ${genre !== allGenres ? "selected" : ""}`}
              label="Genre"
              value={genre}
              displayValue={genre === allGenres ? "Genre" : undefined}
              options={[allGenres, ...genres]}
              onChange={setGenre}
            />
            <Popover
              title="Release year"
              open={yearsOpen}
              onOpenChange={setYearsOpen}
              trigger={
                <button className={`chip ${years ? "selected" : ""}`}>
                  {years
                    ? year && untilYear
                      ? `${year}–${untilYear}`
                      : year
                        ? `From ${year}`
                        : `Until ${untilYear}`
                    : "Year"}
                  <ChevronDown size={14} />
                </button>
              }
            >
              <div className="field-pair">
                <Field label="From">
                  <Input
                    aria-label="From year"
                    inputMode="numeric"
                    placeholder="Any year"
                    value={year}
                    onChange={(e) => setYear(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  />
                </Field>
                <Field label="To">
                  <Input
                    aria-label="To year"
                    inputMode="numeric"
                    placeholder="Any year"
                    value={untilYear}
                    onChange={(e) => setUntilYear(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  />
                </Field>
              </div>
            </Popover>
            <Choice
              className={`chip ${minRating ? "selected" : ""}`}
              label="Minimum rating"
              value={rating}
              displayValue={minRating ? `Rating ${minRating}+` : "Rating"}
              options={ratings}
              onChange={setRating}
            />
            {activeFilters > 0 && (
              <button className="chip chip-clear" onClick={reset}>
                <X size={13} />
                Clear
              </button>
            )}
            {!loading && !error && (
              <span className="filter-note" aria-live="polite">
                {count}
              </span>
            )}
          </div>
        )}
        {error ? (
          <Empty title="Couldn't load the catalog" description={error}>
            <Button onClick={retry}>Retry</Button>
          </Empty>
        ) : browsing && preview !== "empty" ? (
          <>
            {tmdb ? (
              <FeedHome
                loading={loading}
                selected={detail}
                owned={owned}
                onOpen={openMedia}
                onMonitor={onMonitor}
                onList={(next, nextList) => go({ tab: next, list: nextList })}
                onMonitoring={() => navigate("monitoring")}
              />
            ) : (
              <CatalogHome
                movies={movieItems}
                series={seriesItems}
                loading={loading}
                selected={detail}
                owned={owned}
                onOpen={openMedia}
                onMonitor={onMonitor}
                onList={(next) => go({ tab: next, list: undefined })}
                onMonitoring={() => navigate("monitoring")}
                onConnect={() => navigate("settings", "Catalog")}
              />
            )}
            {!native && loading && (
              <Button onClick={() => updateDemo((s) => ({ ...s, scenario: "normal" }))}>
                Finish demo loading
              </Button>
            )}
          </>
        ) : loading ? (
          <>
            <div className="catalog-grid" aria-label="Loading titles" aria-busy="true">
              <PosterSkeletons count={12} />
            </div>
            {!native && (
              <Button onClick={() => updateDemo((s) => ({ ...s, scenario: "normal" }))}>
                Finish demo loading
              </Button>
            )}
          </>
        ) : preview === "empty" || !items.length ? (
          <Empty
            title={query ? `No results for “${query}”` : "No titles found"}
            description="Try a different search or adjust your filters."
          >
            <Button
              onClick={() => {
                reset();
                updateDemo((s) => ({ ...s, scenario: "normal" }));
                if (query) navigate("discover", undefined, routeParams(tab, "", list));
              }}
            >
              Reset search and filters
            </Button>
          </Empty>
        ) : (
          <>
            <PosterGrid
              items={items}
              scroller={page}
              selected={detail}
              owned={owned}
              subtitle={
                query ? (m) => `${m.year} · ${m.kind === "movie" ? "Movie" : "Series"}` : undefined
              }
              memoryKey={JSON.stringify([tab, query, list, sort, feedFilters, settings])}
              onOpen={openMedia}
              onEnd={loadMore}
            />
            {(loadingMore || (feeding && feed.error)) && (
              <div className="grid-status" role="status">
                {loadingMore ? (
                  "Loading more…"
                ) : (
                  <>
                    Couldn't load more titles.
                    <Button variant="ghost" onClick={feed.retry}>
                      Retry
                    </Button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </section>
      <Presence>
        {media && (
          <Drawer key="details" title="Title details" bare onClose={closeDetail}>
            <MovieInspector
              key={media.id}
              media={media}
              onMonitor={onMonitor}
              onClose={closeDetail}
              onExpand={() => go({ detail: media.id, view: "page" })}
            />
          </Drawer>
        )}
      </Presence>
    </>
  );
}

function routeParams(tab: Tab, query: string, list?: string | null, view?: string | null) {
  const params = {
    ...(tab === "home" ? {} : { tab }),
    ...(query ? { q: query } : {}),
    ...(tab !== "home" && !query && list && list !== "trending" ? { list } : {}),
    ...(view ? { view } : {}),
  };
  return Object.keys(params).length ? params : undefined;
}
