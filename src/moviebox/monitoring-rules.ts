import { mediaById } from "./model.ts";
import { scopeName } from "./monitoring-scope.ts";
import { targetLabel } from "./upgrades.ts";
import type { DemoState, DownloadHistoryEntry, Job, LibraryEntry, Rule } from "./types";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** The scheduler keeps checking a rule after an error, so only a paused or complete rule is off. */
export const isWatching = (rule: Rule) => rule.status === "active" || rule.status === "error";
export const isScheduled = (rule: Rule) => isWatching(rule) && rule.scheduleMode !== "manual";

/** A better release is queued or downloading for a rule that upgrades library files. */
export const hasUpgrade = (rule: Rule) => isWatching(rule) && !!rule.upgrade && !!rule.upgradeFound;

export const ruleGroups = [
  { id: "needs", label: "Needs you" },
  { id: "downloading", label: "Downloading" },
  { id: "watching", label: "Watching" },
  { id: "paused", label: "Paused" },
  { id: "complete", label: "Complete" },
] as const;

export type RuleGroup = (typeof ruleGroups)[number]["id"];

const needsCodes = ["needs_provider", "needs_source", "failed"];

/**
 * The code the last check wrote, when it still describes the rule. A rule checked by an older
 * version has none, and "paused" says nothing once the rule runs again.
 */
export function resultCode(rule: Rule) {
  const code = rule.resultCode ?? "";
  return code === "paused" && rule.status !== "paused" ? "" : code;
}

/** Where a rule is listed, so what needs the user comes first. */
export function ruleGroup(rule: Rule): RuleGroup {
  const code = resultCode(rule);
  if (rule.status === "paused") return "paused";
  if (rule.status === "error" || needsCodes.includes(code)) return "needs";
  if (code === "found" || code === "downloading") return "downloading";
  if (rule.status === "complete" || code === "done" || code === "watched") return "complete";
  return !code && hasUpgrade(rule) ? "downloading" : "watching";
}

export type RuleState = { label: string; tag: string; dot?: string };

const lit = { tag: "tag-primary", dot: "" };
const quiet = { tag: "", dot: "idle" };
const urgent = { tag: "tag-warning", dot: "warning" };

const codeStates: Record<string, RuleState> = {
  found: { label: "Found", ...lit },
  downloading: { label: "Downloading", ...lit },
  searching: { label: "Still looking", ...quiet },
  uptodate: { label: "Up to date", ...lit },
  ready: { label: "Not checked yet", ...quiet },
  watched: { label: "Watched", tag: "" },
  done: { label: "In library", ...lit },
  failed: { label: "Failed", ...urgent },
  needs_provider: { label: "Account needed", ...urgent },
  needs_source: { label: "Source needed", ...urgent },
};

export function ruleState(rule: Rule, checking: boolean): RuleState {
  if (checking) return { label: "Checking now", ...lit };
  if (rule.status === "paused") return { label: "Paused", tag: "" };
  const known = codeStates[resultCode(rule)];
  if (known) return known;
  if (rule.status === "error") return { label: "Action needed", ...urgent };
  if (rule.status === "complete") return { label: "Up to date", ...lit };
  if (hasUpgrade(rule)) return { label: "Upgrade found", ...lit };
  if (rule.scheduleMode === "manual") return { label: "Manual only", ...quiet };
  return { label: "Watching", ...lit };
}

export function ruleSummary(rule: Rule) {
  if (rule.upgrade) return `Quality upgrade · to ${targetLabel(rule.quality, rule.upgradePicture)}`;
  return `${scopeName(rule, mediaById(rule.mediaId).kind)} · ${rule.quality}`;
}

const counters =
  /^(\d+) queued · (\d+) downloading · (\d+) waiting for a source · (\d+) failed(?: · (.*))?$/;

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

/**
 * A check result as a sentence. Older versions recorded four counters, zeros included
 * ("0 queued · 0 downloading · …"); those are put into words here, everything else is kept.
 */
export function plainResult(text: string) {
  const match = text.match(counters);
  if (!match) return text;
  const [queued, downloading, waiting, failed] = match.slice(1, 5).map(Number);
  const parts = [
    queued && `${count(queued!, "new download")} started`,
    downloading && `${count(downloading!, "download")} in progress`,
    waiting && `${waiting} not available yet`,
    failed && `${failed} failed`,
  ].filter(Boolean);
  const notes = (match[5] ?? "").split(" · ").filter((note) => note && !note.startsWith("0 "));
  return [...(parts.length ? parts : ["Nothing new to download"]), ...notes].join(" · ");
}

const shortDate = (value: number) =>
  new Date(value).toLocaleDateString([], { month: "short", day: "numeric" });

const clock = (value: number) =>
  new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const isToday = (value: number) => new Date(value).toDateString() === new Date().toDateString();

function ago(value: number, now = Date.now()) {
  const elapsed = now - value;
  if (elapsed < minute) return "Just now";
  if (elapsed < hour) return `${Math.floor(elapsed / minute)} min ago`;
  if (elapsed < day) return `${Math.floor(elapsed / hour)} h ago`;
  return shortDate(value);
}

/** A recorded check reads "time · what happened"; the scheduler writes the time in UTC. */
export function parseCheck(line: string) {
  const split = line.indexOf(" · ");
  if (split < 0) return { when: "", short: "", text: line };
  const when = line.slice(0, split);
  const text = plainResult(line.slice(split + 3));
  const utc = when.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC$/);
  if (!utc) return { when, short: when, text };
  const at = Date.parse(`${utc[1]}T${utc[2]}:00Z`);
  const time = clock(at);
  return isToday(at)
    ? { when: `Today, ${time}`, short: time, text }
    : { when: `${shortDate(at)}, ${time}`, short: shortDate(at), text };
}

export function lastChecked(rule: Rule) {
  if (rule.lastCheckedAt) return ago(rule.lastCheckedAt);
  return (rule.history[0] && parseCheck(rule.history[0]).when) || "Not checked yet";
}

export function nextCheckLabel(rule: Rule, native: boolean) {
  if (rule.scheduleMode === "manual") return "Only when you ask";
  if (rule.status === "paused") return "Paused";
  if (rule.status === "complete") return "Monitor complete";
  if (!rule.nextCheckAt) return native ? "Not scheduled" : "Demo schedule";
  return new Date(rule.nextCheckAt).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const dayStart = (value: number) => new Date(value).setHours(0, 0, 0, 0);
const daysAhead = (value: number, now: number) =>
  Math.round((dayStart(value) - dayStart(now)) / day);

/** After these results the user waits for the next check, not for the next episode. */
const retrying = ["searching", "failed", "needs_provider", "needs_source"];

/**
 * The schedule fact beside a rule's result: when it is checked next while it is still looking or
 * stuck, else when the next episode airs. A rule that checks only on request always says so,
 * because nothing happens by itself.
 */
export function ruleFact(rule: Rule, now = Date.now()) {
  const group = ruleGroup(rule);
  if (group === "paused" || group === "complete") return "";
  if (rule.scheduleMode === "manual") return "checks only when you ask";
  const check = nextCheckFact(rule.nextCheckAt, now);
  const { nextAirAt, nextEpisode } = rule.outcome ?? {};
  if (!nextAirAt || !nextEpisode || nextAirAt <= now) return check;
  if (check && retrying.includes(resultCode(rule))) return check;
  const days = daysAhead(nextAirAt, now);
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : shortDate(nextAirAt);
  return `${nextEpisode} airs ${when}`;
}

function nextCheckFact(at: number | null | undefined, now: number) {
  if (!at) return "";
  // A time that has passed is a check the scheduler is about to start.
  if (at <= now) return "next check any moment";
  const days = daysAhead(at, now);
  if (days <= 0) return `next check ${clock(at)}`;
  const weekday = new Date(at).toLocaleDateString([], { weekday: "short" });
  return `next check ${days < 7 ? `${weekday} ${clock(at)}` : shortDate(at)}`;
}

/** "Check now" never un-pauses silently: on a paused rule the button says what it will do. */
export const checkLabel = (rule: Rule) =>
  rule.status === "paused" ? "Resume and check" : "Check now";

export type Why = { title: string; reason: string; rows: [label: string, value: string][] };

const idle = ["searching", "uptodate", "watched", "ready"];

/**
 * Why the last check downloaded nothing, or why a download failed: the engine's own reason and
 * the counts behind it. Nothing when the check has nothing to explain.
 */
export function whyOf(rule: Rule): Why | undefined {
  const { outcome } = rule;
  if (!outcome) return undefined;
  const code = resultCode(rule);
  const rows: Why["rows"] = [];
  if (outcome.watched) rows.push(["Already watched", String(outcome.watched)]);
  if (outcome.owned) rows.push(["In your library", String(outcome.owned)]);
  if (outcome.waiting) rows.push(["Not found yet", String(outcome.waiting)]);
  if (outcome.failed) rows.push(["Failed", String(outcome.failed)]);
  const reason = outcome.reason ?? "";
  if (!reason && !(idle.includes(code) && rows.length)) return undefined;
  const title =
    code === "failed"
      ? "Why it failed"
      : code === "found" || code === "downloading"
        ? "What is still missing"
        : "Why nothing was downloaded";
  return { title, reason, rows };
}

/** The one line a rule is listed with: what happened, then the schedule fact. */
export function ruleLine(rule: Rule, checking = false, now = Date.now()) {
  const text = checking ? "Checking sources…" : plainResult(rule.result);
  const fact = checking ? "" : ruleFact(rule, now);
  return { text, fact, line: fact ? `${text} · ${fact}` : text };
}

/** Time until the soonest scheduled check, split so the unit can be drawn smaller. */
export function nextCheck(rules: Rule[], now = Date.now()): { value: string; unit?: string } {
  const scheduled = rules.filter(isScheduled);
  if (!scheduled.length) return { value: rules.some(isWatching) ? "On request" : "None" };
  const times = scheduled.flatMap((rule) => (rule.nextCheckAt ? [rule.nextCheckAt] : []));
  if (!times.length) return { value: "Demo schedule" };
  const wait = Math.min(...times) - now;
  if (wait <= 0) return { value: "Now" };
  if (wait < hour) return { value: String(Math.ceil(wait / minute)), unit: "min" };
  if (wait < 2 * day) return { value: String(Math.round(wait / hour)), unit: "h" };
  return { value: String(Math.round(wait / day)), unit: "days" };
}

export type Find = {
  id: string;
  mediaId: string;
  at: number;
  tag: string;
  state: string;
  dot: string;
  page: "downloads" | "history" | "library";
  detail: string;
};

function dayName(value: number) {
  if (isToday(value)) return "Today";
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  return new Date(value).toDateString() === yesterday.toDateString()
    ? "Yesterday"
    : new Date(value).toLocaleDateString([], { weekday: "long" });
}

function findTag({
  mediaId,
  episodes,
  season,
  quality,
}: Pick<Job, "mediaId" | "episodes" | "season" | "quality">) {
  if (mediaById(mediaId).kind === "movie")
    return quality.match(/\b(4k|2160p|1080p|720p|480p)\b/i)?.[0] ?? "Movie";
  if (!episodes.length) return `Season ${season}`;
  return `S${season} · ${episodes.length === 1 ? `E${episodes[0]}` : `${episodes.length} episodes`}`;
}

function fromHistory(entry: DownloadHistoryEntry): Find {
  const when = dayName(entry.finishedAt);
  const [state, dot] =
    entry.status === "completed"
      ? entry.fileExists
        ? [`In Library · ${when}`, ""]
        : [`File missing · ${when}`, "warning"]
      : entry.status === "failed"
        ? [`Failed · ${when}`, "error"]
        : [`Canceled · ${when}`, "idle"];
  return {
    id: entry.jobId,
    mediaId: entry.mediaId,
    at: entry.startedAt,
    tag: findTag(entry),
    state,
    dot,
    page: "history",
    detail: entry.id,
  };
}

function fromJob(job: Job): Find {
  const percent = `${Math.round(job.progress)}%`;
  const [state, dot] = {
    active: [`Downloading · ${percent}`, ""],
    preparing: ["Preparing source", "warning"],
    queued: ["Queued", "idle"],
    scheduled: ["Waiting for download window", "idle"],
    paused: [`Paused · ${percent}`, "idle"],
    failed: ["Failed", "error"],
    canceled: ["Canceled", "idle"],
    completed: [`Downloaded · ${dayName(job.completedAt ?? job.updatedAt ?? 0)}`, ""],
  }[job.status];
  return {
    id: job.id,
    mediaId: job.mediaId,
    at: job.createdAt ?? 0,
    tag: findTag(job),
    state: state!,
    dot: dot!,
    page: "downloads",
    detail: job.id,
  };
}

/** Downloads that monitoring started in the last seven days, newest first, one per download. */
export function recentFinds(
  { jobs, history }: Pick<DemoState, "jobs" | "history">,
  now = Date.now(),
) {
  const finds = new Map<string, Find>();
  for (const entry of [...history].sort((a, b) => a.finishedAt - b.finishedAt))
    if (entry.trigger === "monitoring") finds.set(entry.jobId, fromHistory(entry));
  for (const job of jobs) {
    if (job.trigger !== "monitoring") continue;
    const finished = ["completed", "failed", "canceled"].includes(job.status);
    if (!finished || !finds.has(job.id)) finds.set(job.id, fromJob(job));
  }
  return [...finds.values()].filter((find) => find.at >= now - 7 * day).sort((a, b) => b.at - a.at);
}

export type RuleDownload = Find & {
  /** Why it failed, for a download that did. */
  error?: string;
  /** The failed download is still listed in Downloads and can be started again. */
  retry: boolean;
};

function fromFile(file: LibraryEntry): RuleDownload {
  return {
    id: file.id,
    mediaId: file.mediaId,
    at: 0,
    tag: findTag(file),
    state: file.missing ? "File missing" : "In Library",
    dot: file.missing ? "warning" : "",
    page: "library",
    detail: file.id,
    retry: false,
  };
}

/**
 * Everything one monitor downloaded or is downloading, newest first: where each stands and
 * where to open it. A finished download opens its file in the Library while the file is there.
 */
export function ruleDownloads(
  ruleId: string,
  { jobs, history, library }: Pick<DemoState, "jobs" | "history" | "library">,
): RuleDownload[] {
  const rows = new Map<string, RuleDownload>();
  const saved = new Set<string>();
  for (const entry of [...history].sort((a, b) => a.finishedAt - b.finishedAt)) {
    if (entry.ruleId !== ruleId) continue;
    const failed = entry.status === "failed";
    rows.set(entry.jobId, {
      ...fromHistory(entry),
      error: failed ? entry.error : undefined,
      retry: false,
    });
    if (entry.status === "completed") saved.add(entry.jobId);
    else saved.delete(entry.jobId);
  }
  for (const job of jobs) {
    if (job.ruleId !== ruleId) continue;
    const failed = job.status === "failed";
    const known = rows.get(job.id);
    if (known && ["completed", "failed", "canceled"].includes(job.status)) {
      // History has the finished attempt; the job only adds that a failed one can be retried.
      if (failed) rows.set(job.id, { ...known, error: known.error ?? job.error, retry: true });
      continue;
    }
    rows.set(job.id, { ...fromJob(job), error: failed ? job.error : undefined, retry: failed });
    if (job.status === "completed") saved.add(job.id);
    else saved.delete(job.id);
  }
  for (const file of library) {
    const known = rows.get(file.id);
    if (!known) {
      if (file.ruleId === ruleId) rows.set(file.id, fromFile(file));
    } else if (saved.has(file.id) && !file.missing)
      rows.set(file.id, { ...known, page: "library", detail: file.id });
  }
  return [...rows.values()].sort((a, b) => b.at - a.at);
}
