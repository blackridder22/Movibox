/// <reference types="node" />
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  allAirings,
  calendarWeeks,
  dayLabel,
  daysUntil,
  episodesIn,
  firstWeekday,
  localCopy,
  nextUp,
  quietSeries,
  releaseTime,
  ruleAirings,
  sampleEpisodes,
  waitLabel,
  weekLabel,
} from "../src/moviebox/upcoming-episodes.ts";
import { createDemoState } from "../src/moviebox/model.ts";
import type { Media, Rule } from "../src/moviebox/types.ts";

const systemZone = process.env.TZ;
const inZone = (zone: string) => {
  process.env.TZ = zone;
};
afterEach(() => {
  if (systemZone === undefined) delete process.env.TZ;
  else process.env.TZ = systemZone;
});

const at = (value: string) => Date.parse(value);
const episode = (season: number, number: number, released: string) => ({
  title: `Episode ${number}`,
  season,
  episode: number,
  released,
});
const series = (id: string, episodes: Media["episodes"]): Media => ({
  id,
  title: id,
  year: "2026–",
  kind: "series",
  genre: "",
  genres: [],
  runtime: "",
  rating: 0,
  poster: "",
  episodes,
});
const rule = (patch: Partial<Rule> & { createdAt?: number } = {}): Rule => ({
  ...createDemoState().rules[1]!,
  id: "rule",
  mediaId: "show",
  season: 0,
  future: true,
  status: "active",
  ...patch,
});
const codes = (items: { season: number; episode: number }[]) =>
  items.map((item) => `${item.season}x${item.episode}`);
const localDay = (time: number) => {
  const date = new Date(time);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
};

test("a release with only a date keeps that date in every time zone", () => {
  const show = series("show", [episode(1, 1, "2026-01-08T00:00:00Z")]);
  const dayIn = (zone: string) => {
    inZone(zone);
    const now = at("2026-01-06T12:00:00Z");
    const weeks = calendarWeeks(ruleAirings(rule(), show, now), now, 1);
    const day = weeks[0]!.days.find((item) => item.airings.length)!;
    return [localDay(day.start), day.offset];
  };
  assert.deepEqual(dayIn("America/Anchorage"), ["2026-1-8", 2]);
  assert.deepEqual(dayIn("UTC"), ["2026-1-8", 2]);
  assert.deepEqual(dayIn("Asia/Tokyo"), ["2026-1-8", 2]);
});

test("a dated episode has not aired before its date begins locally", () => {
  inZone("America/Anchorage");
  const show = series("show", [episode(1, 1, "2026-01-08T00:00:00Z")]);
  const airedAt = (now: string) => ruleAirings(rule(), show, at(now))[0]!.aired;
  // Midnight UTC is the afternoon of the 7th in Anchorage.
  assert.equal(airedAt("2026-01-08T02:00:00Z"), false);
  assert.equal(airedAt("2026-01-08T09:00:00Z"), true);
});

test("a release with a time falls on the user's local day", () => {
  inZone("America/Anchorage");
  const show = series("show", [episode(1, 1, "2026-01-08T02:00:00Z")]);
  const now = at("2026-01-06T12:00:00Z");
  const weeks = calendarWeeks(ruleAirings(rule(), show, now), now, 1);
  const day = weeks[0]!.days.find((item) => item.airings.length)!;
  assert.equal(localDay(day.start), "2026-1-7");
});

test("an episode has aired from the moment the scheduler would accept it", () => {
  const show = series("show", [episode(1, 1, "2026-01-08T21:00:00-05:00")]);
  const release = at("2026-01-09T02:00:00Z");
  assert.equal(ruleAirings(rule(), show, release - 1)[0]!.aired, false);
  assert.equal(ruleAirings(rule(), show, release)[0]!.aired, true);
});

test("episodes without a date the scheduler can read are left out", () => {
  for (const released of ["", "soon", "2026-01-08", "2026-01-08T00:00:00"])
    assert.equal(releaseTime(released), undefined);
  const now = at("2026-01-06T12:00:00Z");
  const show = series("show", [episode(1, 1, ""), episode(1, 2, "2026-01-08T00:00:00.000Z")]);
  assert.deepEqual(codes(ruleAirings(rule(), show, now)), ["1x2"]);
});

test("a rule for one season or chosen episodes covers only those, and never specials", () => {
  const now = at("2026-01-01T00:00:00Z");
  const show = series(
    "show",
    [0, 1, 2].flatMap((season) =>
      [1, 2, 3].map((number) =>
        episode(season, number, `2026-0${season + 2}-0${number}T00:00:00Z`),
      ),
    ),
  );
  assert.equal(ruleAirings(rule(), show, now).length, 6);
  assert.deepEqual(codes(ruleAirings(rule({ season: 2 }), show, now)), ["2x1", "2x2", "2x3"]);
  assert.deepEqual(codes(ruleAirings(rule({ season: 2, episodes: [3] }), show, now)), ["2x3"]);
});

test("future episodes are marked as left out when the rule does not include them", () => {
  const now = at("2026-01-06T12:00:00Z");
  const show = series("show", [
    episode(1, 1, "2026-01-01T00:00:00Z"),
    episode(1, 2, "2026-01-05T00:00:00Z"),
    episode(1, 3, "2026-01-08T00:00:00Z"),
  ]);
  const airings = ruleAirings(
    rule({ future: false, createdAt: at("2026-01-03T00:00:00Z") }),
    show,
    now,
  );
  assert.deepEqual(
    airings.map((item) => item.included),
    [true, false, false],
  );
});

test("a paused rule stays on the calendar and gives way to a rule that acts", () => {
  const now = at("2026-01-06T12:00:00Z");
  const titleOf = (id: string) => series(id, [episode(1, 1, "2026-01-08T00:00:00Z")]);
  const paused = rule({ id: "paused", status: "paused" });
  const active = rule({ id: "active" });
  assert.equal(allAirings([paused], titleOf, now)[0]!.rule.id, "paused");
  for (const rules of [
    [paused, active],
    [active, paused],
  ]) {
    const airings = allAirings(rules, titleOf, now);
    assert.equal(airings.length, 1);
    assert.equal(airings[0]!.rule.id, "active");
  }
  const leftOut = rule({ id: "left-out", future: false, createdAt: now });
  assert.equal(allAirings([leftOut, paused], titleOf, now)[0]!.rule.id, "paused");
});

test("the week starts on the day the locale expects", () => {
  assert.equal(firstWeekday("en-US"), 0);
  assert.equal(firstWeekday("fr-FR"), 1);
  assert.equal(firstWeekday("en-GB"), 1);
  inZone("UTC");
  // A Sunday: the last day of a Monday week, the first of a Sunday week.
  const now = at("2026-01-11T12:00:00Z");
  assert.equal(localDay(calendarWeeks([], now, 1)[0]!.start), "2026-1-5");
  assert.equal(localDay(calendarWeeks([], now, 0)[0]!.start), "2026-1-11");
});

test("aired episodes stay for the current week only", () => {
  inZone("UTC");
  const now = at("2026-01-07T12:00:00Z");
  const show = series("show", [
    episode(1, 1, "2026-01-04T23:00:00Z"),
    episode(1, 2, "2026-01-05T00:00:00Z"),
    episode(1, 3, "2026-01-12T00:00:00Z"),
  ]);
  const weeks = calendarWeeks(ruleAirings(rule(), show, now), now, 1);
  assert.equal(weeks.length, 4);
  assert.deepEqual(codes(episodesIn(weeks[0]!)), ["1x2"]);
  assert.deepEqual(codes(episodesIn(weeks[1]!)), ["1x3"]);
});

test("a far episode adds its own week without the empty ones before it", () => {
  inZone("UTC");
  const now = at("2026-01-07T12:00:00Z");
  const show = series("show", [episode(1, 1, "2026-06-03T00:00:00Z")]);
  const weeks = calendarWeeks(ruleAirings(rule(), show, now), now, 1);
  assert.equal(weeks.length, 5);
  assert.equal(localDay(weeks[4]!.start), "2026-6-1");
});

test("weeks with a clock change keep seven whole days", () => {
  inZone("America/New_York");
  for (const [value, first] of [
    ["2026-03-04T12:00:00Z", "2026-3-1"],
    ["2026-10-28T12:00:00Z", "2026-10-25"],
  ] as const) {
    const now = at(value);
    const days = calendarWeeks([], now, 0).flatMap((week) => week.days);
    assert.equal(localDay(days[0]!.start), first);
    assert.equal(new Set(days.map((day) => localDay(day.start))).size, 28);
    assert.ok(days.every((day) => new Date(day.start).getHours() === 0));
    assert.deepEqual(
      days.map((day) => day.offset),
      days.map((_, index) => index + days[0]!.offset),
    );
  }
  assert.equal(daysUntil(at("2026-03-09T04:00:00Z"), at("2026-03-08T05:00:00Z")), 1);
  const show = series("show", [episode(1, 1, "2026-03-09T03:30:00Z")]);
  const now = at("2026-03-04T12:00:00Z");
  const weeks = calendarWeeks(ruleAirings(rule(), show, now), now, 0);
  assert.equal(weeks[1]!.days[0]!.airings.length, 1);
});

test("next up skips what already aired, today included", () => {
  inZone("UTC");
  const now = at("2026-01-07T12:00:00Z");
  const show = series("show", [
    episode(2, 2, "2026-01-07T20:00:00Z"),
    episode(2, 1, "2026-01-07T08:00:00Z"),
  ]);
  const next = nextUp(ruleAirings(rule(), show, now));
  assert.deepEqual(codes([next!]), ["2x2"]);
  assert.equal(waitLabel(next!.at, now), "Today");
  assert.equal(nextUp(ruleAirings(rule({ season: 1 }), show, now)), undefined);
});

test("days and weeks are named the way people say them", () => {
  inZone("UTC");
  const now = at("2026-12-30T12:00:00Z");
  assert.equal(dayLabel(at("2026-12-30T23:00:00Z"), now, "en-US"), "Today");
  assert.equal(dayLabel(at("2026-12-31T00:00:00Z"), now, "en-US"), "Tomorrow");
  assert.equal(dayLabel(at("2026-12-28T00:00:00Z"), now, "en-US"), "Mon, Dec 28");
  assert.equal(dayLabel(at("2027-01-01T00:00:00Z"), now, "en-US", "long"), "Friday, January 1");
  assert.equal(dayLabel(at("2027-12-01T00:00:00Z"), now, "en-US"), "Wed, Dec 1, 2027");
  assert.equal(waitLabel(at("2027-01-02T00:00:00Z"), now), "In 3 days");
  const weeks = calendarWeeks([], now, 1);
  assert.equal(weekLabel(weeks[0]!, "en-US").name, "This week");
  assert.equal(weekLabel(weeks[1]!, "en-US").name, "Next week");
  assert.match(weekLabel(weeks[2]!, "en-US").name, /^Jan 11\s–\s17$/);
});

test("series without episode data are not reported as having nothing announced", () => {
  const now = at("2026-01-07T12:00:00Z");
  const titles: Record<string, Media> = {
    ahead: series("ahead", [episode(1, 1, "2026-01-09T00:00:00Z")]),
    ended: series("ended", [episode(1, 1, "2020-01-09T00:00:00Z")]),
    unknown: series("unknown", []),
  };
  const titleOf = (id: string) => titles[id]!;
  const rules = ["ahead", "ended", "ended", "unknown"].map((mediaId, index) =>
    rule({ id: String(index), mediaId }),
  );
  assert.deepEqual(quietSeries(rules, titleOf, allAirings(rules, titleOf, now)), {
    unknown: ["unknown"],
    silent: ["ended"],
  });
});

test("an aired episode reports its file, its download, or how the last download ended", () => {
  const state = createDemoState();
  const now = at("2026-01-07T12:00:00Z");
  const show = series(
    "severance",
    [1, 3, 12].map((n) => episode(1, n, "2026-01-05T00:00:00Z")),
  );
  const [first, third, twelfth] = ruleAirings(rule({ mediaId: "severance" }), show, now);
  assert.equal(localCopy(first!, state), "library");
  assert.equal(localCopy(third!, state), "active");
  assert.equal(localCopy(twelfth!, state), "none");
  const gone = state.library.map((file) => ({ ...file, missing: true }));
  assert.equal(localCopy(first!, { ...state, library: gone }), "missing");
  const entry = { ...state.history[1]!, episodes: [12], fileExists: false };
  const ended = (status: "completed" | "failed" | "canceled", finishedAt: number) => ({
    ...entry,
    status,
    finishedAt,
  });
  const after = (...history: (typeof entry)[]) => localCopy(twelfth!, { ...state, history });
  assert.equal(after(ended("failed", 1), ended("completed", 2)), "missing");
  assert.equal(after(ended("completed", 1), ended("failed", 2)), "failed");
  assert.equal(after(ended("canceled", 2)), "none");
  // A rule saved under the catalog id still finds files saved under the title's final id.
  assert.equal(localCopy({ ...first!, mediaId: "tmdb:series:1" }, state), "library");
});

test("the preview's sample dates are readable and only cover the demo series", () => {
  const now = at("2026-01-07T12:00:00Z");
  const show = series("silo", sampleEpisodes("silo", now));
  assert.equal(
    waitLabel(nextUp(ruleAirings(rule({ mediaId: "silo" }), show, now))!.at, now),
    "Tomorrow",
  );
  assert.deepEqual(sampleEpisodes("andor", now), []);
});
