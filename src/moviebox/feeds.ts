import { useEffect, useMemo, useState } from "react";
import { backend, native } from "./backend";
import { catalog, registerMedia } from "./model";
import type { Media } from "./types";

export type FeedKind = Media["kind"];
export type FeedList =
  | "trending"
  | "popular"
  | "top_rated"
  | "newest"
  | "now_playing"
  | "upcoming"
  | "on_the_air"
  | "airing_today"
  | "similar";
export type FeedFilters = {
  genre?: number;
  fromYear?: string;
  untilYear?: string;
  minRating?: number;
  /** The TMDB title a "similar" feed is built around. */
  id?: number;
};
export type Genre = { id: number; name: string };
type Feed = { items: Media[]; page: number; hasMore: boolean; total: number; at: number };

export const feedLists: Record<FeedKind, { value: FeedList; label: string }[]> = {
  movie: [
    { value: "trending", label: "Trending" },
    { value: "popular", label: "Popular" },
    { value: "top_rated", label: "Top rated" },
    { value: "now_playing", label: "In cinemas" },
    { value: "upcoming", label: "Coming soon" },
    { value: "newest", label: "Newest" },
  ],
  series: [
    { value: "trending", label: "Trending" },
    { value: "popular", label: "Popular" },
    { value: "top_rated", label: "Top rated" },
    { value: "on_the_air", label: "On the air" },
    { value: "airing_today", label: "Airing today" },
    { value: "newest", label: "Newest" },
  ],
};

// Feeds outlive the page that asked for them, so going back to a list shows it at once.
const feeds = new Map<string, Feed>();
const genreLists = new Map<string, Genre[]>();
const maxFeeds = 32;
const staleAfter = 30 * 60_000;

function remember(key: string, feed: Feed) {
  feeds.delete(key);
  feeds.set(key, feed);
  if (feeds.size > maxFeeds) feeds.delete(feeds.keys().next().value!);
}

const unique = (items: Media[]) => [...new Map(items.map((item) => [item.id, item])).values()];

// The preview has no TMDB, so its feeds are cut from the bundled catalog.
function previewGenres(kind: FeedKind): Genre[] {
  const names = new Set(catalog.filter((item) => item.kind === kind).flatMap((m) => m.genres));
  return [...names].sort().map((name, index) => ({ id: index + 1, name }));
}
function previewFeed(kind: FeedKind, list: FeedList, filters: FeedFilters): Feed {
  const genre = previewGenres(kind).find((g) => g.id === filters.genre)?.name;
  const all = catalog.filter(
    (item) =>
      item.kind === kind &&
      (filters.id === undefined || item.tmdbId !== filters.id) &&
      (!genre || item.genres.includes(genre)) &&
      (!filters.fromYear || +item.year.slice(0, 4) >= +filters.fromYear) &&
      (!filters.untilYear || +item.year.slice(0, 4) <= +filters.untilYear) &&
      item.rating >= (filters.minRating ?? 0),
  );
  const shift = all.length ? (list.length * 5) % all.length : 0;
  const items =
    list === "top_rated"
      ? [...all].sort((a, b) => b.rating - a.rating)
      : list === "newest"
        ? [...all].sort((a, b) => b.year.localeCompare(a.year))
        : list === "trending"
          ? all
          : [...all.slice(shift), ...all.slice(0, shift)];
  return { items, page: 1, hasMore: false, total: items.length, at: 0 };
}

function previewFeedFor(key: string, kind: FeedKind, list: FeedList, filterKey: string) {
  const saved = feeds.get(key);
  if (saved) return saved;
  const feed = previewFeed(kind, list, JSON.parse(filterKey) as FeedFilters);
  remember(key, feed);
  return feed;
}

export function useFeed(
  kind: FeedKind,
  list: FeedList,
  filters: FeedFilters = {},
  { enabled = true, logos = 0, settings = "" } = {},
) {
  const filterKey = JSON.stringify(filters);
  const key = JSON.stringify([kind, list, filterKey, logos, settings]);
  const [, setVersion] = useState(0);
  const [request, setRequest] = useState({ key, page: 1, attempt: 0 });
  const [failure, setFailure] = useState({ key: "", message: "" });
  const page = request.key === key ? request.page : 1;
  const attempt = request.key === key ? request.attempt : 0;
  const feed = native ? feeds.get(key) : previewFeedFor(key, kind, list, filterKey);
  useEffect(() => {
    if (!native || !enabled) return;
    const saved = feeds.get(key);
    const have = saved && (page > 1 || Date.now() - saved.at < staleAfter) ? saved : undefined;
    if (have && (have.page >= page || !have.hasMore)) return;
    let canceled = false;
    void backend<Omit<Feed, "at">>("tmdb.feed", {
      kind,
      list,
      ...(JSON.parse(filterKey) as FeedFilters),
      page: (have?.page ?? 0) + 1,
      logos,
    })
      .then((next) => {
        if (canceled) return;
        registerMedia(next.items);
        remember(key, {
          ...next,
          items: have ? unique([...have.items, ...next.items]) : next.items,
          at: have?.at ?? Date.now(),
        });
        setFailure({ key: "", message: "" });
        setVersion((v) => v + 1);
      })
      .catch((e: Error) => {
        if (!canceled) setFailure({ key, message: e.message });
      });
    return () => {
      canceled = true;
    };
  }, [attempt, enabled, filterKey, key, kind, list, logos, page]);
  const error = failure.key === key ? failure.message : "";
  return {
    items: feed?.items ?? noItems,
    total: feed?.total ?? 0,
    hasMore: !!feed?.hasMore,
    loading: native && enabled && !feed && !error,
    loadingMore: native && !!feed && feed.hasMore && feed.page < page && !error,
    error,
    loadMore: () => {
      const loaded = feeds.get(key);
      if (loaded?.hasMore && loaded.page >= page && !error)
        setRequest({ key, page: loaded.page + 1, attempt });
    },
    retry: () => {
      setFailure({ key: "", message: "" });
      setRequest({ key, page, attempt: attempt + 1 });
    },
  };
}
const noItems: Media[] = [];

export function useGenres(kind: FeedKind, settings = "", enabled = true) {
  const key = `${kind}/${settings}`;
  const [, setVersion] = useState(0);
  const preview = useMemo(() => (native ? noGenres : previewGenres(kind)), [kind]);
  useEffect(() => {
    if (!native || !enabled || genreLists.has(key)) return;
    let canceled = false;
    void backend<{ genres: Genre[] }>("tmdb.genres", { kind })
      .then(({ genres }) => {
        genreLists.set(key, genres);
        if (!canceled) setVersion((v) => v + 1);
      })
      // Without genres the list still works; only the genre filter stays empty.
      .catch(() => {});
    return () => {
      canceled = true;
    };
  }, [enabled, key, kind]);
  return native ? (genreLists.get(key) ?? noGenres) : preview;
}
const noGenres: Genre[] = [];
