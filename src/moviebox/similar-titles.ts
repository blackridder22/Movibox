import { useMemo } from "react";
import { native } from "./backend";
import { useFeed } from "./feeds";
import { useCatalogSettings, useTmdbCatalog } from "./titles";
import type { Media } from "./types";

/** Movies like this one, for the row under its sources. */
export function useSimilarMovies(media: Media) {
  const tmdb = useTmdbCatalog();
  const settings = useCatalogSettings();
  const similar = useFeed("movie", "similar", media.tmdbId ? { id: media.tmdbId } : undefined, {
    enabled: !native || (tmdb && !!media.tmdbId),
    settings,
  });
  return useMemo(
    () => similar.items.filter((item) => item.id !== media.id).slice(0, 20),
    [media.id, similar.items],
  );
}
