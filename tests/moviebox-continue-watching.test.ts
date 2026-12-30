/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  continueWatching,
  episodeCode,
  nextEpisode,
  type Paused,
} from "../src/moviebox/continue-watching.ts";
import { createDemoState, defaultPreferences, mediaById } from "../src/moviebox/model.ts";
import { newRule, rulesFor } from "../src/moviebox/rule-defaults.ts";
import type { Media, WatchState } from "../src/moviebox/types.ts";

const now = Date.parse("2026-06-01T00:00:00Z");
const episode = (season: number, number: number, released = "2026-01-01T00:00:00Z") => ({
  title: `Episode ${number}`,
  season,
  episode: number,
  released,
});
const title = (id: string, patch: Partial<Media> = {}): Media => ({
  id,
  title: id,
  kind: "series",
  year: "2020",
  genre: "",
  genres: [],
  runtime: "",
  rating: 0,
  poster: "",
  episodes: [],
  ...patch,
});
const watched = (season: number, number: number, watchedAt = 10) => ({
  season,
  episode: number,
  watchedAt,
});
const run = (titles: Media[], watchStates: WatchState[], paused: Paused[] = []) =>
  continueWatching({
    watchStates,
    paused,
    mediaById: (id) => titles.find((item) => item.id === id) ?? title(id, { kind: "movie" }),
    now,
  });

test("the next episode follows the furthest one watched, across seasons and without specials", () => {
  const show = title("show", {
    episodes: [episode(0, 1), episode(2, 1), episode(1, 2), episode(1, 1), episode(1, 3)],
  });
  assert.deepEqual(nextEpisode(show, [watched(1, 1)], now), episode(1, 2));
  assert.deepEqual(nextEpisode(show, [watched(1, 1), watched(1, 3)], now), episode(2, 1));
  // Nothing after the furthest one: the skipped episode is what is left.
  assert.deepEqual(
    nextEpisode(show, [watched(1, 1), watched(1, 3), watched(2, 1)], now),
    episode(1, 2),
  );
  assert.equal(
    nextEpisode(show, [watched(1, 1), watched(1, 2), watched(1, 3), watched(2, 1)], now),
    undefined,
  );
});

test("an episode that has not aired, or has no date yet, is not next", () => {
  const show = title("show", {
    episodes: [episode(1, 1), episode(1, 2, "2026-12-01T00:00:00Z"), episode(1, 3, "")],
  });
  assert.equal(nextEpisode(show, [watched(1, 1)], now), undefined);
  const gap = title("gap", { episodes: [episode(1, 1), episode(1, 2, ""), episode(1, 3)] });
  assert.equal(nextEpisode(gap, [watched(1, 1)], now)?.episode, 2);
  const undated = title("undated", { episodes: [episode(1, 1, ""), episode(1, 2, "")] });
  assert.equal(nextEpisode(undated, [watched(1, 1)], now)?.episode, 2);
});

test("started series are listed by last watch, and finished or unknown ones are not", () => {
  const episodes = [episode(1, 1), episode(1, 2)];
  const result = run(
    [title("old", { episodes }), title("new", { episodes }), title("done", { episodes })],
    [
      // An import touches updatedAt, so only the watch dates count as activity.
      { mediaId: "old", episodes: [watched(1, 1, 5)], updatedAt: 99 },
      { mediaId: "new", episodes: [watched(1, 1, 8)], updatedAt: 1 },
      { mediaId: "done", episodes: [watched(1, 1), watched(1, 2)], updatedAt: 1 },
      { mediaId: "imported", episodes: [watched(1, 1, 7)], updatedAt: 1 },
      { mediaId: "special", episodes: [watched(0, 1)], updatedAt: 1 },
      { mediaId: "film", movieWatchedAt: 4, episodes: [], updatedAt: 4 },
    ],
  );
  assert.deepEqual(
    result.entries.map((entry) => [entry.media.id, episodeCode(entry)]),
    [
      ["new", "S1 · E2"],
      ["old", "S1 · E2"],
    ],
  );
  assert.deepEqual(result.unknown, ["imported"]);
});

test("paused playback adds progress and loses to anything watched later", () => {
  const episodes = [episode(1, 1), episode(1, 2), episode(1, 3)];
  const titles = [
    title("same", { episodes }),
    title("ahead", { episodes }),
    title("behind", { episodes }),
    title("film", { kind: "movie" }),
    title("seen", { kind: "movie" }),
  ];
  const { entries } = run(
    titles,
    [
      { mediaId: "same", episodes: [watched(1, 1, 50)], updatedAt: 1 },
      { mediaId: "ahead", episodes: [watched(1, 1, 10)], updatedAt: 1 },
      { mediaId: "behind", episodes: [watched(1, 2, 90)], updatedAt: 1 },
      { mediaId: "seen", movieWatchedAt: 80, episodes: [], updatedAt: 1 },
    ],
    [
      { mediaId: "same", progress: 20, pausedAt: 40, season: 1, episode: 2 },
      { mediaId: "ahead", progress: 30, pausedAt: 60, season: 1, episode: 3 },
      { mediaId: "ahead", progress: 70, pausedAt: 20, season: 1, episode: 2 },
      { mediaId: "behind", progress: 40, pausedAt: 30, season: 1, episode: 1 },
      { mediaId: "film", progress: 42, pausedAt: 70 },
      { mediaId: "seen", progress: 90, pausedAt: 79 },
    ],
  );
  assert.deepEqual(
    entries.map((entry) => [entry.media.id, episodeCode(entry), entry.progress]),
    [
      ["behind", "S1 · E3", undefined],
      ["film", "", 42],
      ["ahead", "S1 · E3", 30],
      ["same", "S1 · E2", 20],
    ],
  );
});

test("a title known by its TMDB ID and its IMDb ID appears once", () => {
  const local = title("tmdb:series:7", { tmdbId: 7, episodes: [episode(1, 1), episode(1, 2)] });
  const { entries } = run(
    [local, title("tt7", { tmdbId: 7 })],
    [{ mediaId: local.id, episodes: [watched(1, 1, 10)], updatedAt: 1 }],
    [{ mediaId: "tt7", progress: 15, pausedAt: 20, season: 1, episode: 2 }],
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.progress, 15);
});

test("the demo workspace has one started series", () => {
  const { entries } = continueWatching({
    watchStates: createDemoState().watchStates,
    paused: [],
    mediaById,
  });
  assert.deepEqual(
    entries.map((entry) => [entry.media.id, episodeCode(entry)]),
    [["severance", "S1 · E3"]],
  );
});

test("a new rule carries the user's defaults and is found under either title ID", () => {
  const preferences = { ...defaultPreferences, quality: "1080p or better", folder: "/media" };
  const media = title("tt7", { title: "Show", tmdbId: 7 });
  const rule = newRule(media, preferences);
  assert.equal(rule.name, "Show · 1080p or better");
  assert.equal(rule.language, preferences.language);
  assert.equal(rule.cron, preferences.cron);
  assert.equal(rule.destination, "/media");
  // A series monitor starts with new episodes only, in every season.
  assert.deepEqual([rule.scope, rule.season, rule.episodes], ["new", 0, []]);
  assert.deepEqual(newRule(media, preferences, { season: 2, episodes: [3] }).episodes, [3]);
  assert.deepEqual(rulesFor([rule], media), [rule]);
  const early = { ...rule, mediaId: "tmdb:series:7" };
  assert.deepEqual(rulesFor([early], media), [early]);
  assert.deepEqual(rulesFor([{ ...rule, mediaId: "tmdb:movie:7" }], media), []);
});
