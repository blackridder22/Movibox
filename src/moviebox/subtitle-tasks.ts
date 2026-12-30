import type { SubtitleTask } from "./types.ts";

const looking = ["queued", "running", "retrying", "waiting"];

export function subtitleActions(task: SubtitleTask, now = Date.now()) {
  const active = ["queued", "running"].includes(task.state);
  const done = task.state === "done" || task.state === "canceled";
  const cooldown = Math.max(
    task.quotaUntil ?? 0,
    ["quota", "rate_limited"].includes(task.reason ?? "") ? task.nextCheckAt : 0,
  );
  return {
    retry: !active && !done && cooldown <= now,
    import: !active && !done && task.reason !== "file_missing",
    cooldown: cooldown > now ? cooldown : undefined,
    settings: [
      "not_configured",
      "authentication",
      "no_safe_match",
      "provider_unavailable",
    ].includes(task.reason ?? ""),
    library: task.reason === "file_missing" || task.reason === "file_unavailable",
    /** Opening Find subtitles makes sense while the video is there to add one to. */
    choose: task.reason !== "file_missing" && task.reason !== "file_unavailable",
    dismiss: task.state !== "done",
  };
}

export function selectSubtitleTasks(
  tasks: SubtitleTask[],
  target?: string | null,
  id?: string | null,
) {
  if (!id) return tasks;
  return tasks.filter((task) =>
    target === "bundle"
      ? task.bundleId === id
      : target === "rule"
        ? task.ruleId === id
        : task.jobId === id,
  );
}

export type SubtitleGroup = "attention" | "looking" | "missing" | "done";

/**
 * Which part of the list a task belongs to. Only a task MoviBox cannot continue without the
 * user counts as needing attention; one that is still looking is not a problem.
 */
export function taskGroup(task: SubtitleTask): SubtitleGroup {
  if (task.state === "done") return "done";
  if (task.state === "needs_attention") return "attention";
  if (looking.includes(task.state)) return "looking";
  return "missing";
}

export const subtitleGroups: { id: SubtitleGroup; title: string; note: string }[] = [
  {
    id: "attention",
    title: "Needs you",
    note: "MoviBox cannot continue with these until something is fixed.",
  },
  {
    id: "looking",
    title: "Still looking",
    note: "Nothing to do. MoviBox looks again by itself.",
  },
  {
    id: "missing",
    title: "Nothing found",
    note: "MoviBox stopped looking. Choose a subtitle yourself, or dismiss these.",
  },
  { id: "done", title: "Saved", note: "" },
];

export function groupTasks(tasks: SubtitleTask[]) {
  const groups: Record<SubtitleGroup, SubtitleTask[]> = {
    attention: [],
    looking: [],
    missing: [],
    done: [],
  };
  for (const task of tasks) groups[taskGroup(task)].push(task);
  return groups;
}

export function subtitleProgress(tasks: SubtitleTask[]) {
  const groups = groupTasks(tasks);
  return {
    ready: groups.done.length,
    pending: groups.looking.length,
    attention: groups.attention.length,
    missing: groups.missing.length,
  };
}

/** The line shown above the downloads list. Says nothing alarming while a search just runs. */
export function progressLine(tasks: SubtitleTask[]) {
  const counts = subtitleProgress(tasks);
  return [
    counts.attention && `${counts.attention} ${counts.attention === 1 ? "needs" : "need"} you`,
    counts.pending && `${counts.pending} still looking`,
    counts.missing && `${counts.missing} not found`,
    counts.ready && `${counts.ready} saved`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What a monitor's pass over videos already on disk did, for the note shown after saving it. */
export function repairNote(repair: { queued: number; videos: number; missing: number }) {
  const plural = (value: number) => (value === 1 ? "" : "s");
  return [
    repair.queued
      ? `Looking for ${repair.queued} missing subtitle${plural(repair.queued)}.`
      : repair.videos
        ? "Your videos already have a subtitle search."
        : "",
    repair.missing &&
      `${repair.missing} video file${plural(repair.missing)} could not be found on disk.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function taskStateLabel(task: SubtitleTask) {
  return (
    {
      done: "Saved",
      queued: "Waiting to start",
      running: "Searching now",
      retrying: "Will try again",
      waiting: "Still looking",
      needs_attention: "Needs you",
      not_found: "Nothing found",
      canceled: "Stopped",
    }[task.state] ?? "Stopped"
  );
}

export function taskTone(task: SubtitleTask): "info" | "warning" | "success" {
  const group = taskGroup(task);
  return group === "attention" ? "warning" : group === "done" ? "success" : "info";
}

/** The video a task belongs to: its title, and the episode when it is one. */
export function taskTitle(task: SubtitleTask) {
  const episode = task.episodes?.length
    ? ` · S${String(task.season ?? 1).padStart(2, "0")}E${task.episodes
        .map((number) => String(number).padStart(2, "0"))
        .join("-E")}`
    : "";
  return `${task.label ?? "Downloaded video"}${episode}`;
}

/** The tasks a "Dismiss all" in this group puts away. */
export function dismissible(tasks: SubtitleTask[]) {
  return tasks.filter((task) => subtitleActions(task).dismiss).map((task) => task.id);
}
