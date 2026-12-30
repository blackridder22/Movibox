import type { SourceProviderReport, SourceSearchReport } from "./source-rows";

/** A search as the list shows it at one moment: finished, or what has arrived so far. */
export type LiveSearch = {
  /** The report to list releases from: the finished one, or the one so far. */
  shown?: SourceSearchReport;
  /** The finished report. Notes about what each source did are written from this one only. */
  report?: SourceSearchReport;
  /** Nothing to list yet. */
  waiting: boolean;
  /** What is still going on, as a sentence. Empty once the search has finished. */
  asking: string;
};

/**
 * What to show of a running or finished search. Releases are listed as soon as one source has
 * answered; until then the search is `waiting`.
 */
export function liveSearch(
  task: { result?: SourceSearchReport; partial?: SourceSearchReport } | undefined,
  running: boolean,
): LiveSearch {
  if (!running) return { shown: task?.result, report: task?.result, waiting: false, asking: "" };
  const partial = task?.partial;
  return {
    shown: partial,
    waiting: !partial?.sources.length,
    asking: partial?.summary || "Asking your sources…",
  };
}

/** How long ago something was listed, as part of a sentence: "2 hours ago". */
export function listedAgo(at: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "a moment ago";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1_440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1_440), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

const names = (list: string[]) =>
  list.length <= 1
    ? (list[0] ?? "")
    : list.length <= 3
      ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`
      : `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`;

/**
 * The preview's stand-in for a search that is still running: `answered` of the report's
 * sources have answered, in the order they are listed, and the rest are still being asked.
 * With `checked` false the newest answer's releases do not say yet whether they are ready.
 */
export function demoArrival(
  report: SourceSearchReport,
  answered: number,
  checked = true,
): SourceSearchReport {
  const total = report.providers.length;
  if (report.state !== "matches" || answered >= total) return report;
  const done = new Set(report.providers.slice(0, answered).map((provider) => provider.id));
  const newest = report.providers[answered - 1]?.id;
  const sources = report.sources
    .filter((source) => done.has(source.origin?.id))
    .map((source) =>
      !checked && source.origin?.id === newest && !source.direct
        ? { ...source, checking: true }
        : source,
    );
  const pending = report.providers.slice(answered).map((provider) => provider.name);
  const usable = sources.filter((source) => !source.blocked).length;
  return {
    ...report,
    state: "searching",
    partial: true,
    pending,
    finishedAt: null,
    sources,
    providers: report.providers.map(
      (provider): SourceProviderReport =>
        done.has(provider.id)
          ? provider
          : {
              ...provider,
              status: "searching",
              received: 0,
              accepted: 0,
              rejected: {},
              message: "Asking…",
            },
    ),
    summary: usable
      ? `${usable} release${usable === 1 ? "" : "s"} so far. Still asking ${names(pending)}.`
      : `Asking ${names(pending)}…`,
  };
}

/** When each of the preview's sources "answers", and when its releases are "checked". */
export const demoArrivalSteps = [
  { after: 0, answered: 0, checked: true },
  { after: 450, answered: 1, checked: false },
  { after: 800, answered: 1, checked: true },
  { after: 1300, answered: 2, checked: true },
  { after: 1900, answered: 3, checked: true },
] as const;
