/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoState, defaultPreferences } from "../src/moviebox/model.ts";
import {
  coverNotice,
  existingMonitors,
  idsOf,
  progressOf,
  refusedFor,
  scopeSentence,
  seenOf,
} from "../src/moviebox/monitoring-plan.ts";
import {
  checkLabel,
  parseCheck,
  plainResult,
  ruleDownloads,
  ruleFact,
  ruleGroup,
  ruleGroups,
  ruleLine,
  ruleState,
  ruleSummary,
  whyOf,
} from "../src/moviebox/monitoring-rules.ts";
import {
  covers,
  includesRelease,
  ruleScope,
  scopeFields,
  scopeMark,
  scopeName,
} from "../src/moviebox/monitoring-scope.ts";
import {
  languageOptions,
  lowerQuality,
  qualityOptions,
  withCurrent,
} from "../src/moviebox/release-options.ts";
import { newRule, rulesFor } from "../src/moviebox/rule-defaults.ts";
import { scheduleSentence } from "../src/moviebox/schedule.ts";
import { ruleAirings } from "../src/moviebox/upcoming-episodes.ts";
import type {
  DownloadHistoryEntry,
  Job,
  LibraryEntry,
  Media,
  Rule,
  RuleOutcome,
} from "../src/moviebox/types.ts";

const now = Date.parse("2026-12-27T12:00:00Z");
const hour = 60 * 60 * 1000;
const day = 24 * hour;
const date = (offset: number) => new Date(now + offset * day).toISOString().replace(".000", "");

const title = (id: string, kind: Media["kind"], extra: Partial<Media> = {}): Media => ({
  id,
  title: id,
  year: "2026",
  kind,
  genre: "",
  genres: [],
  runtime: "",
  rating: 0,
  poster: "",
  episodes: [],
  ...extra,
});
const episode = (season: number, number: number, offset: number) => ({
  title: `Episode ${number}`,
  season,
  episode: number,
  released: date(offset),
});
// Season 1 is out, season 2 has two episodes out and two ahead.
const show = title("tt1", "series", {
  tmdbId: 1,
  episodes: [
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((number) => episode(1, number, -400 + number)),
    episode(2, 1, -14),
    episode(2, 2, -7),
    episode(2, 3, 8),
    episode(2, 4, 15),
    { title: "Special", season: 0, episode: 1, released: date(-30) },
  ],
});
const film = title("tt9", "movie", { tmdbId: 9 });
const rule = (patch: Partial<Rule> = {}): Rule => ({
  ...newRule(show, defaultPreferences),
  ...patch,
});
/** A rule as an older version saved it: no scope, no result code, no outcome. */
const old = (patch: Partial<Rule> = {}): Rule => {
  const { scope: _, ...rest } = rule();
  return { ...rest, future: false, season: 1, scheduleMode: "manual", ...patch };
};
const outcome = (patch: Partial<RuleOutcome> = {}): RuleOutcome => ({
  found: 0,
  downloading: 0,
  waiting: 0,
  failed: 0,
  watched: 0,
  owned: 0,
  nextAirAt: null,
  nextEpisode: null,
  reason: null,
  ...patch,
});
const none = { watched: new Set<string>(), owned: new Set<string>() };

test("a rule's scope is read from the new field, else from the fields older rules have", () => {
  assert.deepEqual(ruleScope(rule({ scope: "new", season: 0 })), {
    scope: "new",
    season: 0,
    earlier: false,
    later: true,
  });
  assert.deepEqual(ruleScope(rule({ scope: "all", season: 3 })).season, 0);
  assert.deepEqual(ruleScope(rule({ scope: "season", season: 2 })), {
    scope: "season",
    season: 2,
    earlier: true,
    later: true,
  });
  // Older rules: `future` decided whether later episodes count, season 0 meant every season.
  assert.deepEqual(ruleScope(old({ future: true, season: 0 })), {
    scope: "all",
    season: 0,
    earlier: true,
    later: true,
  });
  assert.deepEqual(ruleScope(old({ future: true, season: 2 })).scope, "season");
  assert.deepEqual(ruleScope(old({ future: false, season: 1 })), {
    scope: "season",
    season: 1,
    earlier: true,
    later: false,
  });
  assert.deepEqual(scopeFields("new", 4), { scope: "new", future: true, season: 0 });
  assert.deepEqual(scopeFields("season", 4), { scope: "season", future: true, season: 4 });
});

test("a scope covers its seasons and decides by air date what is included", () => {
  const s2 = rule({ scope: "season", season: 2 });
  assert.equal(covers(s2, { season: 2, episode: 1 }), true);
  assert.equal(covers(s2, { season: 1, episode: 1 }), false);
  assert.equal(covers(rule({ scope: "all", season: 0 }), { season: 0, episode: 1 }), false);
  assert.equal(covers({ ...s2, episodes: [3] }, { season: 2, episode: 1 }), false);
  const created = now;
  assert.equal(includesRelease(rule({ scope: "new" }), created - day, created), false);
  assert.equal(includesRelease(rule({ scope: "new" }), created + day, created), true);
  assert.equal(includesRelease(rule({ scope: "all" }), created - day, created), true);
  assert.equal(includesRelease(old({ future: false }), created + day, created), false);
  assert.equal(includesRelease(old({ future: false }), created - day, created), true);
  assert.equal(includesRelease(old({ future: true }), created + day, created), true);
});

test("the calendar reads the same scope: new-episode rules skip what aired before them", () => {
  const fresh = rule({ scope: "new", season: 0, createdAt: now });
  const listed = ruleAirings(fresh, show, now);
  assert.equal(listed.length, 12);
  assert.deepEqual(
    listed.filter((item) => item.included).map((item) => [item.season, item.episode]),
    [
      [2, 3],
      [2, 4],
    ],
  );
  // An older season-1 rule without `future` covers only season 1, and nothing after its creation.
  const legacy = ruleAirings(old({ createdAt: now - 500 * day }), show, now);
  assert.equal(legacy.length, 8);
  assert.equal(
    legacy.every((item) => !item.included),
    true,
  );
  assert.equal(
    ruleAirings(old({ future: true, season: 0, createdAt: now }), show, now).every(
      (item) => item.included,
    ),
    true,
  );
});

test("scopes are named in plain words, for old rules too", () => {
  assert.equal(scopeName(rule({ scope: "new" }), "series"), "New episodes");
  assert.equal(scopeName(rule({ scope: "all" }), "series"), "Every unwatched episode");
  assert.equal(scopeName(rule({ scope: "season", season: 2 }), "series"), "Season 2");
  assert.equal(scopeName(old(), "series"), "Season 1, aired episodes");
  assert.equal(scopeName(old({ season: 0 }), "series"), "Aired episodes");
  assert.equal(scopeName(old({ future: true, season: 0 }), "series"), "Every unwatched episode");
  assert.equal(
    scopeName(rule({ scope: "season", season: 2, episodes: [3, 4] }), "series"),
    "Season 2 · 2 episodes",
  );
  assert.equal(scopeName(rule(), "movie"), "First release");
  assert.deepEqual(
    [rule({ scope: "new" }), rule({ scope: "all" }), old({ season: 3 })].map(scopeMark),
    ["New", "All", "S3"],
  );
  assert.equal(
    ruleSummary({ ...rule({ scope: "new" }), mediaId: "severance" }),
    "New episodes · 4K or better",
  );
});

test("a new monitor checks on its own and a series starts with new episodes", () => {
  const series = newRule(show, defaultPreferences);
  assert.equal(series.scheduleMode, "scheduled");
  assert.deepEqual([series.scope, series.future, series.season], ["new", true, 0]);
  const season = newRule(show, defaultPreferences, { season: 2 });
  assert.deepEqual([season.scope, season.future, season.season], ["season", true, 2]);
  const some = newRule(show, defaultPreferences, { season: 2, episodes: [3] });
  assert.deepEqual([some.scope, some.season, some.episodes], ["season", 2, [3]]);
  const movie = newRule(film, defaultPreferences);
  assert.equal(movie.scope, undefined);
  assert.equal(movie.scheduleMode, "scheduled");
  assert.equal(scheduleSentence(series), "every 6 hours");
  assert.equal(
    scheduleSentence({ ...series, scheduleMode: "manual" }),
    "only when you press Check now",
  );
  assert.equal(
    scheduleSentence({ ...series, frequency: "Custom schedule", cron: "30 9 * * *" }),
    "every day at 09:30",
  );
  assert.equal(
    scheduleSentence({ ...series, frequency: "Custom schedule", cron: "*/7 * * * *" }),
    "on its custom schedule",
  );
});

test("watched and owned episodes are found under either ID of a title", () => {
  const ids = idsOf(show, "tmdb:series:1");
  assert.deepEqual([...ids].sort(), ["tmdb:series:1", "tt1"]);
  const seen = seenOf(
    ids,
    [
      { mediaId: "tt1", episodes: [{ season: 1, episode: 1, watchedAt: 1 }], updatedAt: 1 },
      {
        mediaId: "tmdb:series:1",
        episodes: [{ season: 1, episode: 2, watchedAt: 1 }],
        updatedAt: 1,
      },
      { mediaId: "tt2", movieWatchedAt: 1, episodes: [], updatedAt: 1 },
    ],
    [
      { mediaId: "tt1", season: 2, episodes: [1], missing: false },
      { mediaId: "tt1", season: 2, episodes: [2], missing: true },
    ],
  );
  assert.deepEqual([...seen.watched], ["1:1", "1:2"]);
  assert.deepEqual([...seen.owned], ["2:1"]);
  assert.equal(seen.movieWatched, false);
  const movie = seenOf(
    idsOf(film),
    [{ mediaId: "tmdb:movie:9", movieWatchedAt: 5, episodes: [], updatedAt: 5 }],
    [{ mediaId: "tt9", season: 1, episodes: [], missing: false }],
  );
  assert.deepEqual([movie.movieWatched, movie.movieOwned], [true, true]);
});

test("each choice says what would happen for this title", () => {
  const watched = new Set(["1:1", "1:2", "1:3", "1:4", "1:5", "1:6", "1:7", "1:8"]);
  const all = { scope: "all", season: 0 } as const;
  const some = progressOf(show.episodes, all, { watched, owned: new Set(["2:1"]) }, now);
  assert.deepEqual(
    [some.out, some.watched, some.owned, some.rest, some.next?.episode],
    [10, 8, 1, 1, 3],
  );
  assert.equal(
    scopeSentence(all, some, "en-US"),
    "10 episodes are out; you have watched 8 and 1 is in your library. MoviBox downloads the other 1 and each new one.",
  );
  assert.equal(
    scopeSentence(all, progressOf(show.episodes, all, { ...none, watched }, now), "en-US"),
    "10 episodes are out; you have watched 8. MoviBox downloads the other 2 and each new one.",
  );
  assert.equal(
    scopeSentence(all, progressOf(show.episodes, all, none, now), "en-US"),
    "10 episodes are out. MoviBox downloads all 10 and each new one.",
  );
  const season = { scope: "season", season: 2 } as const;
  const two = progressOf(show.episodes, season, { ...none, watched: new Set(["2:1", "2:2"]) }, now);
  assert.deepEqual([two.out, two.watched, two.rest], [2, 2, 0]);
  assert.equal(
    scopeSentence(season, two, "en-US"),
    "Season 2: 2 episodes are out; you have watched all 2. MoviBox has nothing to download now and gets each later one of this season when it airs.",
  );
  const fresh = { scope: "new", season: 0 } as const;
  const ahead = progressOf(show.episodes, fresh, none, now);
  assert.deepEqual([ahead.out, ahead.rest, ahead.next?.season], [0, 0, 2]);
  assert.match(
    scopeSentence(fresh, ahead, "en-US"),
    /^Episodes that are already out are left alone\. MoviBox downloads each new one, starting with S02E03 on Jan \d+\.$/,
  );
  // Without episode data the sentence promises nothing it cannot count.
  const unknown = progressOf([], all, none, now);
  assert.equal(unknown.known, false);
  assert.equal(
    scopeSentence(all, unknown),
    "MoviBox downloads every episode you have not watched, then each new one.",
  );
  assert.equal(
    scopeSentence(fresh, unknown),
    "Episodes that are already out are left alone. MoviBox downloads each new one when it airs.",
  );
  assert.equal(
    scopeSentence(
      { scope: "season", season: 3 },
      progressOf(show.episodes, { scope: "season", season: 3 }, none, now),
    ),
    "MoviBox downloads every episode of season 3 you have not watched, then each later one of this season.",
  );
});

test("a monitor that would have nothing to download says so before it is created", () => {
  const all = { scope: "all", season: 0 } as const;
  const everything = new Set(show.episodes.map((item) => `${item.season}:${item.episode}`));
  const done = progressOf(show.episodes, all, { watched: everything, owned: new Set() }, now);
  const seen = { movieWatched: false, movieOwned: false };
  assert.deepEqual(coverNotice("series", all, done, seen), {
    title: "You have already watched every episode that is out",
    text: "This monitor has nothing to download now. It still downloads new episodes when they air.",
  });
  const owned = progressOf(show.episodes, all, { watched: new Set(), owned: everything }, now);
  assert.equal(
    coverNotice("series", all, owned, seen)?.title,
    "Every episode that is out is already in your library",
  );
  assert.equal(
    coverNotice("series", all, progressOf(show.episodes, all, none, now), seen),
    undefined,
  );
  // "New episodes" never touches what is out, so there is nothing to warn about.
  assert.equal(coverNotice("series", { scope: "new" }, done, seen), undefined);
  const movie = progressOf([], all, none, now);
  assert.match(
    coverNotice("movie", all, movie, { movieWatched: true, movieOwned: true })!.title,
    /already watched this movie/,
  );
  assert.match(
    coverNotice("movie", all, movie, { movieWatched: false, movieOwned: true }, true)!.text,
    /choose Quality upgrade/,
  );
  assert.equal(coverNotice("movie", all, movie, seen), undefined);
});

test("an existing monitor for the same title is found, under either ID", () => {
  const titles = new Map([show, film].map((media) => [media.id, media]));
  const titleOf = (id: string) => titles.get(id) ?? title(id, "movie");
  const draft = rule({ scope: "new", season: 0 });
  const same = rule({ id: "a", scope: "all", season: 0 });
  assert.deepEqual(existingMonitors([same], draft, show, titleOf), [{ rule: same, same: true }]);
  // The draft itself, and other titles, never count.
  assert.deepEqual(
    existingMonitors([draft, rule({ id: "b", mediaId: "tt5" })], draft, show, titleOf),
    [],
  );
  // Stored under the temporary ID, or the draft is: still the same title.
  const early = rule({ id: "c", mediaId: "tmdb:series:1" });
  assert.equal(existingMonitors([early], draft, show, titleOf)[0]?.same, true);
  const stub = title("tmdb:series:1", "series", { tmdbId: 1 });
  assert.equal(
    existingMonitors([same], { ...draft, mediaId: stub.id }, stub, titleOf)[0]?.rule.id,
    "a",
  );
  // Different seasons, or a new-release monitor beside an upgrade, are different monitors.
  const s1 = rule({ id: "s1", scope: "season", season: 1 });
  const s2 = rule({ scope: "season", season: 2 });
  assert.deepEqual(existingMonitors([s1], s2, show, titleOf), [{ rule: s1, same: false }]);
  assert.equal(existingMonitors([s1], { ...s2, season: 1 }, show, titleOf)[0]?.same, true);
  assert.equal(existingMonitors([s1], draft, show, titleOf)[0]?.same, true);
  const upgrade = rule({ id: "u", upgrade: true });
  assert.equal(existingMonitors([upgrade], draft, show, titleOf)[0]?.same, false);
  assert.equal(
    existingMonitors([upgrade], { ...draft, upgrade: true }, show, titleOf)[0]?.same,
    true,
  );
  // Older season rules still count as covering their season.
  assert.equal(existingMonitors([old({ id: "o", season: 1 })], s2, show, titleOf)[0]?.same, false);
  assert.equal(existingMonitors([old({ id: "o", season: 0 })], s2, show, titleOf)[0]?.same, true);
  // The one that blocks comes first.
  assert.deepEqual(
    existingMonitors([upgrade, same], draft, show, titleOf).map((item) => item.rule.id),
    ["a", "u"],
  );
  // A movie has no seasons to tell two monitors apart.
  const movie = { ...newRule(film, defaultPreferences), id: "m" };
  assert.equal(
    existingMonitors([movie], newRule(film, defaultPreferences), film, titleOf)[0]?.same,
    true,
  );
  assert.deepEqual(rulesFor([same], stub, titleOf), [same]);
  assert.deepEqual(rulesFor([same], stub), []);
  assert.equal(refusedFor("This title already has a monitor: Severance · 4K"), "Severance · 4K");
  assert.equal(refusedFor("Choose a destination"), undefined);
});

test("every result code has a group, and what needs the user comes first", () => {
  assert.deepEqual(
    ruleGroups.map((group) => group.id),
    ["needs", "downloading", "watching", "paused", "complete"],
  );
  const group = (resultCode: string, patch: Partial<Rule> = {}) =>
    ruleGroup(rule({ resultCode, ...patch }));
  assert.deepEqual(
    ["needs_provider", "needs_source", "failed"].map((code) => group(code)),
    ["needs", "needs", "needs"],
  );
  assert.equal(group("uptodate", { status: "error" }), "needs");
  assert.deepEqual([group("found"), group("downloading")], ["downloading", "downloading"]);
  assert.deepEqual(
    ["searching", "uptodate", "ready"].map((code) => group(code)),
    ["watching", "watching", "watching"],
  );
  assert.deepEqual(
    [group("done", { status: "complete" }), group("watched")],
    ["complete", "complete"],
  );
  assert.equal(group("paused", { status: "paused" }), "paused");
  // Paused by the user wins over whatever the last check said.
  assert.equal(group("failed", { status: "paused" }), "paused");
  // A resumed rule is no longer described by "paused".
  assert.equal(group("paused"), "watching");
  // Rules without a code fall back to their status.
  assert.deepEqual(
    (["error", "active", "paused", "complete"] as const).map((status) =>
      ruleGroup(old({ status })),
    ),
    ["needs", "watching", "paused", "complete"],
  );
  assert.equal(ruleGroup(old({ upgrade: true, upgradeFound: true })), "downloading");
});

test("the tag follows the result code and keeps the older labels without one", () => {
  const label = (resultCode: string, patch: Partial<Rule> = {}) =>
    ruleState(rule({ resultCode, ...patch }), false).label;
  assert.deepEqual(
    [
      "found",
      "downloading",
      "searching",
      "uptodate",
      "ready",
      "watched",
      "done",
      "failed",
      "needs_provider",
      "needs_source",
    ].map((code) => label(code)),
    [
      "Found",
      "Downloading",
      "Still looking",
      "Up to date",
      "Not checked yet",
      "Watched",
      "In library",
      "Failed",
      "Account needed",
      "Source needed",
    ],
  );
  assert.equal(ruleState(rule({ resultCode: "failed" }), false).tag, "tag-warning");
  assert.equal(label("failed", { status: "paused" }), "Paused");
  assert.equal(ruleState(rule({ resultCode: "failed" }), true).label, "Checking now");
  assert.equal(label("something new"), "Watching");
  assert.equal(ruleState(old(), false).label, "Manual only");
  assert.equal(ruleState(old({ status: "error" }), false).label, "Action needed");
});

test("the old counters line is put into words, everything else is shown as it is", () => {
  const line = (queued: number, downloading: number, waiting: number, failed: number) =>
    `${queued} queued · ${downloading} downloading · ${waiting} waiting for a source · ${failed} failed`;
  assert.equal(plainResult(line(0, 0, 0, 0)), "Nothing new to download");
  assert.equal(plainResult(line(3, 0, 0, 0)), "3 new downloads started");
  assert.equal(
    plainResult(line(1, 2, 1, 1)),
    "1 new download started · 2 downloads in progress · 1 not available yet · 1 failed",
  );
  assert.equal(
    plainResult(`${line(0, 0, 0, 0)} · 2 subtitle tasks queued · 0 missing videos skipped`),
    "Nothing new to download · 2 subtitle tasks queued",
  );
  assert.equal(plainResult("No 1080p release yet"), "No 1080p release yet");
  assert.equal(plainResult("Found 3 episodes · downloading"), "Found 3 episodes · downloading");
  assert.equal(
    parseCheck(`2026-12-27 09:00 UTC · ${line(0, 0, 0, 0)}`).text,
    "Nothing new to download",
  );
});

test("a rule is listed with what happened and the schedule fact", () => {
  const scheduled = rule({
    resultCode: "searching",
    result: "No 1080p release yet",
    nextCheckAt: new Date(now).setHours(18, 0, 0, 0),
  });
  const fact = ruleFact(scheduled, new Date(now).setHours(10, 0, 0, 0));
  assert.match(fact, /^next check \d{1,2}:00/);
  assert.equal(
    ruleLine(scheduled, false, new Date(now).setHours(10)).line,
    `No 1080p release yet · ${fact}`,
  );
  assert.match(ruleFact({ ...scheduled, nextCheckAt: now + 2 * day }, now), /^next check \w{3} \d/);
  // The next episode says more than the next check.
  const airing = rule({
    resultCode: "uptodate",
    result: "Nothing to download right now",
    nextCheckAt: now + hour,
    outcome: outcome({ nextAirAt: now + 8 * day, nextEpisode: "S02E05" }),
  });
  assert.match(ruleFact(airing, now), /^S02E05 airs Jan \d+$/);
  assert.match(
    ruleFact({ ...airing, outcome: outcome({ nextAirAt: now + day, nextEpisode: "S02E05" }) }, now),
    /^S02E05 airs tomorrow$/,
  );
  // An air date that has passed is no longer a fact.
  assert.match(
    ruleFact({ ...airing, outcome: outcome({ nextAirAt: now - day, nextEpisode: "S02E05" }) }, now),
    /^next check /,
  );
  // While it is still looking, the next check is what the user waits for.
  assert.match(ruleFact({ ...airing, resultCode: "searching" }, now), /^next check /);
  assert.equal(ruleFact({ ...scheduled, nextCheckAt: now - hour }, now), "next check any moment");
  // Nothing happens by itself for a rule that checks on request, so the line says so.
  assert.equal(ruleFact({ ...airing, scheduleMode: "manual" }, now), "checks only when you ask");
  assert.equal(ruleFact(old(), now), "checks only when you ask");
  assert.equal(ruleFact(rule({ status: "paused", nextCheckAt: now + hour }), now), "");
  assert.equal(ruleFact(rule({ resultCode: "done", status: "complete" }), now), "");
  assert.deepEqual(ruleLine(scheduled, true, now), {
    text: "Checking sources…",
    fact: "",
    line: "Checking sources…",
  });
  // An old rule's line is its result, in words when it was the counters.
  assert.equal(
    ruleLine(
      old({ result: "0 queued · 0 downloading · 0 waiting for a source · 0 failed" }),
      false,
      now,
    ).line,
    "Nothing new to download · checks only when you ask",
  );
});

test("the inspector explains a check only when there is something to explain", () => {
  const searching = rule({
    resultCode: "searching",
    outcome: outcome({ waiting: 2, watched: 8, reason: "12 releases were in another language." }),
  });
  assert.deepEqual(whyOf(searching), {
    title: "Why nothing was downloaded",
    reason: "12 releases were in another language.",
    rows: [
      ["Already watched", "8"],
      ["Not found yet", "2"],
    ],
  });
  // Counts alone explain an idle check; they do not explain one that found something.
  assert.equal(
    whyOf(rule({ resultCode: "uptodate", outcome: outcome({ owned: 3 }) }))?.rows.length,
    1,
  );
  assert.equal(whyOf(rule({ resultCode: "found", outcome: outcome({ owned: 3 }) })), undefined);
  assert.equal(
    whyOf(
      rule({ resultCode: "found", outcome: outcome({ waiting: 1, reason: "One is not out." }) }),
    )?.title,
    "What is still missing",
  );
  assert.equal(
    whyOf(
      rule({ resultCode: "failed", outcome: outcome({ failed: 1, reason: "The link expired." }) }),
    )?.title,
    "Why it failed",
  );
  assert.equal(whyOf(rule({ resultCode: "uptodate", outcome: outcome() })), undefined);
  // A rule checked by an older version has no outcome to read.
  assert.equal(whyOf(old()), undefined);
  assert.equal(checkLabel(rule()), "Check now");
  assert.equal(checkLabel(rule({ status: "paused" })), "Resume and check");
});

test("a monitor lists its own downloads with where to open each", () => {
  const job = (patch: Partial<Job>): Job => ({
    id: "j",
    mediaId: "severance",
    label: "Show",
    quality: "1080p",
    size: 1,
    progress: 40,
    status: "active",
    speed: 1,
    destination: "",
    episodes: [3],
    season: 2,
    events: [],
    createdAt: now,
    ruleId: "r",
    trigger: "monitoring",
    ...patch,
  });
  const entry = (patch: Partial<DownloadHistoryEntry>): DownloadHistoryEntry => ({
    id: "h",
    jobId: "done",
    mediaId: "severance",
    label: "Show",
    status: "completed",
    quality: "1080p",
    destination: "",
    size: 1,
    season: 2,
    episodes: [1],
    attempt: 1,
    startedAt: now - 2 * day,
    finishedAt: now - 2 * day + hour,
    trigger: "monitoring",
    ruleId: "r",
    fileExists: true,
    events: [],
    ...patch,
  });
  const file = (patch: Partial<LibraryEntry>): LibraryEntry => ({
    id: "done",
    mediaId: "severance",
    quality: "1080p",
    size: 1,
    missing: false,
    episodes: [1],
    season: 2,
    path: "",
    ...patch,
  });
  const rows = ruleDownloads("r", {
    jobs: [
      job({}),
      job({
        id: "bad",
        status: "failed",
        error: "The link expired",
        createdAt: now - day,
        episodes: [2],
      }),
      job({ id: "other", ruleId: "x" }),
    ],
    history: [
      entry({}),
      entry({
        id: "h2",
        jobId: "bad",
        status: "failed",
        error: "The link expired",
        startedAt: now - day,
        episodes: [2],
      }),
      entry({ id: "h3", jobId: "else", ruleId: "x" }),
    ],
    library: [file({}), file({ id: "kept", ruleId: "r", episodes: [9] }), file({ id: "else" })],
  });
  assert.deepEqual(
    rows.map((row) => [row.id, row.page, row.detail, row.retry, row.tag]),
    [
      ["j", "downloads", "j", false, "S2 · E3"],
      ["bad", "history", "h2", true, "S2 · E2"],
      ["done", "library", "done", false, "S2 · E1"],
      ["kept", "library", "kept", false, "S2 · E9"],
    ],
  );
  assert.equal(rows[1]!.error, "The link expired");
  assert.match(rows[0]!.state, /^Downloading · 40%$/);
  // A file that is gone is opened where its download is recorded.
  assert.equal(
    ruleDownloads("r", { jobs: [], history: [entry({})], library: [file({ missing: true })] })[0]!
      .page,
    "history",
  );
});

test("accepting lower quality goes one step down, and stops at any quality", () => {
  assert.deepEqual(
    qualityOptions.map((quality) => lowerQuality(quality)),
    [
      "1080p or better",
      "720p or better",
      "720p or better",
      "Any quality",
      "Any quality",
      undefined,
    ],
  );
  assert.equal(lowerQuality("4K"), "1080p or better");
  assert.equal(lowerQuality("1080p+"), "720p or better");
  assert.equal(lowerQuality("480p"), "Any quality");
  assert.equal(lowerQuality(""), undefined);
  assert.deepEqual(withCurrent(qualityOptions, "1080p or better"), qualityOptions);
  assert.deepEqual(withCurrent(qualityOptions, "1080p+")[0], "1080p+");
  assert.equal(languageOptions[0], "Original language");
  assert.equal(languageOptions.at(-1), "Any language");
});

test("the preview has a rule for every group, and one rule as older versions saved it", () => {
  const { rules } = createDemoState();
  assert.deepEqual(
    [...new Set(rules.map(ruleGroup))].sort(),
    ruleGroups.map((group) => group.id).sort(),
  );
  const legacy = rules.filter((item) => !item.resultCode && !item.outcome && !item.upgrade);
  assert.equal(legacy.length > 0, true);
  assert.equal(
    legacy.some((item) => item.scope === undefined),
    true,
  );
  for (const code of ["needs_provider", "needs_source", "failed", "searching", "found"])
    assert.equal(
      rules.some((item) => item.resultCode === code),
      true,
      code,
    );
  assert.equal(
    rules.some((item) => item.outcome?.reason),
    true,
  );
});
