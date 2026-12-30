import { native, useCatalog } from "./backend";
import { useSlice } from "./store";
import type { Media } from "./types";

// Catalogs are requested per kind, so searching both kinds means two lists merged by rank.
export function useTitles(query: string, enabled = true) {
  const settings = useCatalogSettings();
  const movies = useCatalog("movie", query, settings, enabled);
  const series = useCatalog("series", query, settings, enabled);
  return { movies, series };
}

// Changing the catalog or its language starts every title list over.
export function useCatalogSettings() {
  const preferences = useSlice("preferences");
  return `${preferences.catalogProvider}/${preferences.catalogLanguage}`;
}

// The full Discover runs on TMDB; the preview shows it with its bundled titles.
export function useTmdbCatalog() {
  const preferences = useSlice("preferences");
  return !native || (!!preferences.tmdbConnected && preferences.catalogProvider === "tmdb");
}

// "136 min" reads better as "2h 16m"; anything else is shown as the catalog wrote it.
export function runtimeLabel(runtime: string) {
  const minutes = /^(\d+) ?min$/.exec(runtime.trim());
  if (!minutes) return runtime;
  const total = Number(minutes[1]);
  return total < 60 ? `${total}m` : `${Math.floor(total / 60)}h ${total % 60}m`;
}

export const ofKind = (items: Media[], kind: Media["kind"]) =>
  items.filter((item) => item.kind === kind);

export function mergeTitles(movies: Media[], series: Media[]) {
  const merged = new Map<string, Media>();
  for (let i = 0; i < Math.max(movies.length, series.length); i++) {
    for (const item of [movies[i], series[i]]) if (item) merged.set(item.id, item);
  }
  return [...merged.values()];
}

// The native catalog already filters by query; the preview catalog is filtered here.
export const matchesQuery = (item: Media, query: string) =>
  native || item.title.toLowerCase().includes(query.trim().toLowerCase());
