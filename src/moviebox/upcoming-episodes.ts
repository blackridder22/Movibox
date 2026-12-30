// Which episodes of the monitored series fall on which day. Days are the user's local days, and the
// caller passes the current time in. What a rule covers follows `check_rule` in scheduler.rs.
import { covers, includesRelease } from "./monitoring-scope.ts";
import type { DemoState, Job, Media, Rule } from "./types";

type Episode = Media["episodes"][number];

export type Airing = {
  key: string;
  /** The title as the rule names it. */
  mediaId: string;
  media: Media;
  season: number;
  episode: number;
  title: string;
  /** The instant the scheduler compares with the clock. */
  at: number;
  /** The start of the local day the episode is listed on. */
  day: number;
  aired: boolean;
  rule: Rule;
  /** False when the rule leaves this episode out because of when it aired. */
  included: boolean;
};
export type Day = { start: number; offset: number; airings: Airing[] };
export type Week = { start: number; offset: number; days: Day[] };

const dayLength = 24 * 60 * 60 * 1000;

export function startOfDay(time: number) {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

// Counting calendar days instead of adding hours keeps weeks with a clock change seven days long.
function addDays(time: number, days: number) {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** Whole calendar days from `now` to `time`; negative in the past. */
export const daysUntil = (time: number, now: number) =>
  Math.round((startOfDay(time) - startOfDay(now)) / dayLength);

const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

/** The scheduler ignores a release date without a time and offset, so the calendar does too. */
export function releaseTime(released: string) {
  const time = instant.test(released) ? Date.parse(released) : NaN;
  return Number.isNaN(time) ? undefined : time;
}

/**
 * The local day an episode is listed on. A release at midnight UTC is a date without a time
 * (TMDB sends only dates), so it keeps that date in every time zone, as the series page shows it.
 */
export function releaseDay(released: string, at: number) {
  if (!/T00:00:00(\.0+)?(Z|[+-]00:00)$/i.test(released)) return startOfDay(at);
  const date = new Date(at);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).getTime();
}

/** The dated episodes one rule covers, in release order. */
export function ruleAirings(rule: Rule, media: Media, now: number): Airing[] {
  const { createdAt = now } = rule;
  return media.episodes
    .flatMap((item) => {
      const at = covers(rule, item) ? releaseTime(item.released) : undefined;
      if (at === undefined) return [];
      const day = releaseDay(item.released, at);
      return {
        key: `${rule.mediaId}:${item.season}:${item.episode}`,
        mediaId: rule.mediaId,
        media,
        season: item.season,
        episode: item.episode,
        title: item.title,
        at,
        day,
        // West of UTC a dated episode would otherwise count as aired the afternoon before its date.
        aired: Math.max(at, day) <= now,
        rule,
        included: includesRelease(rule, at, createdAt),
      };
    })
    .sort(inOrder);
}

const inOrder = (a: Airing, b: Airing) =>
  a.at - b.at ||
  a.media.title.localeCompare(b.media.title) ||
  a.season - b.season ||
  a.episode - b.episode;

const statusRank = { active: 3, error: 2, paused: 1, complete: 0 };
const rank = ({ rule, included }: Airing) => (included ? 4 : 0) + statusRank[rule.status];

/** Every rule's episodes. One that several rules cover is listed once, under the rule that acts on it. */
export function allAirings(rules: Rule[], titleOf: (id: string) => Media, now: number) {
  const airings = new Map<string, Airing>();
  for (const rule of rules)
    for (const airing of ruleAirings(rule, titleOf(rule.mediaId), now)) {
      const known = airings.get(airing.key);
      if (!known || rank(airing) > rank(known)) airings.set(airing.key, airing);
    }
  return [...airings.values()].sort(inOrder);
}

export const nextUp = (airings: Airing[]) => airings.find((airing) => !airing.aired);

const sundayFirst = new Set(
  "AG AS BD BR BS BT BW BZ CA CO DM DO ET GT GU HK HN ID IL IN JM JP KE KH KR LA MH MM MO MT MX MZ NI NP PA PE PH PK PR PT PY SA SG SV TH TT TW UM US VE VI WS YE ZA ZW".split(
    " ",
  ),
);

/** The first day of the week for a locale, as `Date.getDay` counts: 0 is Sunday, 1 is Monday. */
export function firstWeekday(locale: string) {
  type WeekInfo = { firstDay: number };
  const info = new Intl.Locale(locale) as Intl.Locale & {
    getWeekInfo?: () => WeekInfo;
    weekInfo?: WeekInfo;
  };
  const first = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay;
  if (first !== undefined) return first % 7;
  return sundayFirst.has(info.maximize().region ?? "") ? 0 : 1;
}

/**
 * The current week and the ones after it. The first `weeks` are always listed; later weeks only
 * when an episode falls in them, so a far date is never hidden behind rows of empty weeks.
 */
export function calendarWeeks(airings: Airing[], now: number, firstDay: number, weeks = 4): Week[] {
  const today = startOfDay(now);
  const first = addDays(today, -((new Date(today).getDay() - firstDay + 7) % 7));
  const byDay = new Map<number, Airing[]>();
  for (const airing of airings) {
    const { day } = airing;
    if (day < first) continue;
    const list = byDay.get(day);
    if (list) list.push(airing);
    else byDay.set(day, [airing]);
  }
  const last = Math.max(first, ...byDay.keys());
  const list: Week[] = [];
  for (let offset = 0; ; offset++) {
    const start = addDays(first, offset * 7);
    if (offset >= weeks && start > last) return list;
    const days = Array.from({ length: 7 }, (_, index) => {
      const day = addDays(start, index);
      return { start: day, offset: daysUntil(day, now), airings: byDay.get(day) ?? [] };
    });
    if (offset < weeks || days.some((day) => day.airings.length))
      list.push({ start, offset, days });
  }
}

export const episodesIn = (week: Week) => week.days.flatMap((day) => day.airings);

/** The monitored series without episode data, and those whose rules have nothing ahead. */
export function quietSeries(rules: Rule[], titleOf: (id: string) => Media, airings: Airing[]) {
  const ahead = new Set(airings.filter((airing) => !airing.aired).map((item) => item.mediaId));
  const ids = [...new Set(rules.map((rule) => rule.mediaId))];
  return {
    unknown: ids.filter((id) => !titleOf(id).episodes.length),
    silent: ids.filter((id) => titleOf(id).episodes.length && !ahead.has(id)),
  };
}

const finished = ["completed", "canceled"];

export type LocalCopy = "library" | "missing" | "failed" | "none" | Job["status"];

/** What this device has of an episode: its file, else its download, else how the last one ended. */
export function localCopy(
  { mediaId, media, season, episode }: Airing,
  { jobs, history, library }: Pick<DemoState, "jobs" | "history" | "library">,
): LocalCopy {
  const same = (item: { mediaId: string; season: number; episodes: number[] }) =>
    // A rule can still name a title by its catalog id after the title got its final one.
    (item.mediaId === mediaId || item.mediaId === media.id) &&
    item.season === season &&
    item.episodes.includes(episode);
  const files = library.filter(same);
  if (files.some((file) => !file.missing)) return "library";
  const job = jobs.find((item) => !finished.includes(item.status) && same(item));
  if (job) return job.status;
  if (files.length) return "missing";
  const last = history
    .filter(same)
    .reduce<DemoState["history"][number] | undefined>(
      (latest, entry) => (latest && latest.finishedAt >= entry.finishedAt ? latest : entry),
      undefined,
    );
  if (last?.status === "completed") return last.fileExists ? "library" : "missing";
  return last?.status === "failed" ? "failed" : "none";
}

export const episodeCode = ({ season, episode }: Pick<Airing, "season" | "episode">) =>
  `S${season} · E${episode}`;

/** From this many days away a month and day alone could be read as the wrong year. */
const yearFrom = 300;

const nearDays: Record<number, string> = { [-1]: "Yesterday", 0: "Today", 1: "Tomorrow" };

/** "Today", "Tomorrow", else the weekday and date, with the year when it is far away. */
export function dayLabel(time: number, now: number, locale?: string, weekday?: "short" | "long") {
  const days = daysUntil(time, now);
  const near = nearDays[days];
  if (near) return near;
  return new Intl.DateTimeFormat(locale, {
    weekday: weekday ?? "short",
    month: weekday === "long" ? "long" : "short",
    day: "numeric",
    year: Math.abs(days) < yearFrom ? undefined : "numeric",
  }).format(time);
}

/** "Today", "Tomorrow", "In 3 days". */
export function waitLabel(time: number, now: number) {
  const days = daysUntil(time, now);
  return nearDays[days] ?? `In ${days} days`;
}

export function weekLabel({ start, offset }: Week, locale?: string) {
  const range = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).formatRange(
    start,
    addDays(start, 6),
  );
  return offset < 2 ? { name: offset ? "Next week" : "This week", range } : { name: range };
}

const samples: Record<string, { from: number; days: number[] }> = {
  dark: { from: 4, days: [-1, 3, 10, 17] },
  foundation: { from: 2, days: [-2, 0, 7, 14, 21] },
  silo: { from: 6, days: [1, 8, 15, 22] },
};

/** Sample dates for the browser preview, whose bundled series have none of their own. */
export function sampleEpisodes(mediaId: string, now: number): Episode[] {
  const sample = samples[mediaId];
  if (!sample) return [];
  return sample.days.map((day, index) => ({
    title: `Episode ${sample.from + index}`,
    season: 1,
    episode: sample.from + index,
    released: new Date(new Date(addDays(now, day)).setHours(21)).toISOString(),
  }));
}
