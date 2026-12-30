import { useEffect, useSyncExternalStore } from "react";
import { backend, native } from "./backend";
import type { Paused } from "./continue-watching";
import { registerMedia } from "./model";
import { useSlice } from "./store";
import type { Media } from "./types";

export type Watchlist = {
  ids: string[];
  /** Every title on the watchlist, including those past the ones shown. */
  total: number;
  /** The watchlist is longer than MoviBox reads, so `total` is a minimum. */
  more: boolean;
  /** Titles left out because nothing here can open them. */
  skipped: number;
};
type Lists = { user: string; watchlist?: Watchlist; paused?: Paused[] };
type Reply<T> = { items: (T & { media: Media })[] };

const day = 24 * 60 * 60 * 1000;
// The preview has no Trakt account; these are titles from its bundled catalog.
const previewLists: Lists = {
  user: "",
  watchlist: {
    ids: [
      "oppenheimer",
      "shogun",
      "foundation",
      "everything-everywhere",
      "slow-horses",
      "her",
      "the-last-of-us",
      "moonrise-kingdom",
      "succession",
    ],
    total: 9,
    more: false,
    skipped: 0,
  },
  paused: [
    { mediaId: "perfect-days", progress: 42, pausedAt: Date.now() - day / 8 },
    { mediaId: "andor", progress: 35, pausedAt: Date.now() - 3 * day, season: 2, episode: 5 },
  ],
};

// Lists outlive the page that asked for them, so coming back to Discover shows them at once.
let lists: Lists = native ? { user: "" } : previewLists;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function publish(user: string, part: Partial<Lists>) {
  lists = { ...(lists.user === user ? lists : {}), ...part, user };
  listeners.forEach((listener) => listener());
}

export async function loadWatchlist(user: string, refresh = false) {
  const reply = await backend<Reply<{ mediaId: string }> & Omit<Watchlist, "ids">>(
    "trakt.watchlist",
    { refresh },
  );
  registerMedia(reply.items.map((item) => item.media));
  const { total, more, skipped } = reply;
  const watchlist = { ids: reply.items.map((item) => item.mediaId), total, more, skipped };
  publish(user, { watchlist });
  return watchlist;
}

async function loadPaused(user: string) {
  const reply = await backend<Reply<Paused>>("trakt.playback");
  registerMedia(reply.items.map((item) => item.media));
  publish(user, { paused: reply.items });
}

// The backend reads the Trakt watchlist but cannot add to it yet, so only the preview's can change.
export const canEditWatchlist = !native;
export function toggleWatchlist(id: string) {
  const { watchlist } = lists;
  if (!canEditWatchlist || !watchlist) return;
  const ids = watchlist.ids.includes(id)
    ? watchlist.ids.filter((item) => item !== id)
    : [id, ...watchlist.ids];
  publish(lists.user, { watchlist: { ...watchlist, ids, total: ids.length } });
}

const none: Lists = { user: "" };

/** The user's Trakt lists. The backend answers from memory until its ten minutes are over. */
export function useTraktLists(): Lists {
  const { traktConnected, traktUser = "" } = useSlice("preferences");
  const current = useSyncExternalStore(subscribe, () => lists);
  useEffect(() => {
    if (!native || !traktConnected) return;
    // The backend logs a failure; Discover keeps what it had.
    void loadPaused(traktUser).catch(() => {});
    void loadWatchlist(traktUser).catch(() => {});
  }, [traktConnected, traktUser]);
  if (!native) return current;
  return traktConnected && current.user === traktUser ? current : none;
}
