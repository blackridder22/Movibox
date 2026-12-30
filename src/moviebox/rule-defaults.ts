import { scopeFields } from "./monitoring-scope.ts";
import type { Media, Preferences, Rule } from "./types";

/**
 * A new monitor with the user's default quality, language, schedule and destination. It checks on
 * its own. A series gets its new episodes only, unless a season or some of its episodes are asked for.
 */
export function newRule(
  media: Pick<Media, "id" | "title" | "kind">,
  preferences: Preferences,
  target: { episodes?: number[]; season?: number } = {},
): Rule {
  const series = media.kind === "series";
  const scope = target.season || target.episodes?.length ? "season" : "new";
  return {
    id: crypto.randomUUID(),
    mediaId: media.id,
    name: `${media.title} · ${preferences.quality}`,
    quality: preferences.quality,
    language: preferences.language,
    scheduleMode: "scheduled",
    frequency: preferences.frequency,
    cron: preferences.cron,
    timezone: preferences.timezone,
    window: preferences.transferWindow,
    destination: preferences.folder,
    skipExisting: true,
    future: false,
    episodes: target.episodes ?? [],
    season: target.season ?? 1,
    ...(series && scopeFields(scope, target.season ?? 1)),
    status: "active",
    result: "Waiting for its first check",
    history: [],
  };
}

/** The same title can be stored under its IMDb ID or, until it is opened, its TMDB ID. */
export const titleIds = (media: Media) =>
  media.tmdbId ? [media.id, `tmdb:${media.kind}:${media.tmdbId}`] : [media.id];

/**
 * The rules for a title, under either of its IDs. With `titleOf`, a rule saved under the other ID
 * of a title the catalog knows by both is found too.
 */
export function rulesFor(rules: Rule[], media: Media, titleOf?: (id: string) => Media) {
  const ids = new Set(titleIds(media));
  return rules.filter(
    (rule) =>
      ids.has(rule.mediaId) ||
      (titleOf && titleIds(titleOf(rule.mediaId)).some((id) => ids.has(id))),
  );
}
