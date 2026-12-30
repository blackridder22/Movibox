// What the monitors of the browser preview report: one for every state a real monitor can be in.
// Severance is left as older versions saved it (no scope, no result code, the counters line), so
// the preview also shows how such a rule reads.
import type { DemoState, Rule, RuleOutcome } from "./types";

const hour = 60 * 60 * 1000;
const day = 24 * hour;

const outcome = (patch: Partial<RuleOutcome>): RuleOutcome => ({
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

/** The time as older versions recorded a check: "2026-12-27 15:00 UTC". */
const stamp = (time: number) =>
  `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;

const added = (id: string, mediaId: string, name: string, patch: Partial<Rule>): Rule => ({
  id,
  mediaId,
  name,
  quality: "1080p or better",
  language: "English",
  scheduleMode: "scheduled",
  frequency: "6 hours",
  cron: "0 */6 * * *",
  timezone: "America/Anchorage",
  window: "Any time",
  destination: "Movies",
  skipExisting: true,
  future: false,
  season: 1,
  status: "active",
  result: "",
  history: [],
  ...patch,
});

/** Gives the preview's monitors their results and ties the preview's downloads to them. */
export function demoMonitoring(state: DemoState): DemoState {
  const now = Date.now();
  const nextCheckAt = Math.ceil((now + hour) / hour) * hour;
  const lastCheckedAt = now - 2 * hour;
  const checked = { scheduleMode: "scheduled" as const, nextCheckAt, lastCheckedAt };
  const patches: Record<string, Partial<Rule>> = {
    "rule-interstellar": {
      ...checked,
      resultCode: "downloading",
      result: "Downloading Interstellar in 4K.",
      outcome: outcome({ downloading: 1 }),
    },
    "rule-severance": {
      result: "0 queued · 0 downloading · 0 waiting for a source · 0 failed",
      history: [
        `${stamp(now - 3 * hour)} · 0 queued · 0 downloading · 0 waiting for a source · 0 failed`,
        `${stamp(now - 27 * hour)} · 2 queued · 0 downloading · 7 waiting for a source · 0 failed`,
      ],
    },
    "rule-silo": {
      ...checked,
      ...{ scope: "all", future: true, season: 0 },
      resultCode: "paused",
      nextCheckAt: null,
    },
    "rule-foundation": {
      ...checked,
      ...{ scope: "new", future: true, season: 0 },
      resultCode: "needs_provider",
      result: "Your debrid account did not accept its key. Connect it again to keep checking.",
      outcome: outcome({ reason: null }),
    },
    "rule-dune": {
      ...checked,
      status: "active",
      resultCode: "found",
      result: "Found Dune in 4K. The download is waiting for a free slot.",
      outcome: outcome({ found: 1 }),
    },
    "rule-dark": {
      ...checked,
      ...{ scope: "season", future: true, season: 1 },
      resultCode: "searching",
      result: "No 4K release with German audio yet for 2 episodes.",
      outcome: outcome({
        waiting: 2,
        owned: 3,
        nextAirAt: now + 3 * day,
        nextEpisode: "S01E05",
        reason:
          "14 releases were below 4K and 6 had English audio only. Nothing was a cinema recording.",
      }),
    },
  };
  const extra = [
    added("rule-blade-runner-2049", "blade-runner-2049", "Blade Runner 2049 · 4K or better", {
      ...checked,
      quality: "4K or better",
      resultCode: "failed",
      result: "The download of Blade Runner 2049 failed.",
      outcome: outcome({
        failed: 1,
        reason: "The link from your debrid account expired before the download started.",
      }),
    }),
    added("rule-the-bear", "the-bear", "The Bear · 1080p or better", {
      ...checked,
      ...{ scope: "all", future: true, season: 0 },
      destination: "Series",
      status: "error",
      resultCode: "needs_source",
      result: "No source is set up to search. Add one in Settings.",
      outcome: outcome({}),
    }),
    added("rule-slow-horses", "slow-horses", "Slow Horses · 1080p or better", {
      ...checked,
      ...{ scope: "new", future: true, season: 0 },
      destination: "Series",
      resultCode: "uptodate",
      result: "Nothing to download right now.",
      outcome: outcome({ nextAirAt: now + 6 * day, nextEpisode: "S05E03" }),
    }),
    added("rule-her", "her", "Her · 1080p or better", {
      ...checked,
      resultCode: "watched",
      result: "You have already watched Her, so nothing is downloaded.",
      outcome: outcome({ watched: 1 }),
    }),
    added("rule-past-lives", "past-lives", "Past Lives · 1080p or better", {
      ...checked,
      status: "complete",
      resultCode: "done",
      result: "Past Lives is in your library.",
      outcome: outcome({ owned: 1 }),
    }),
  ];
  const owners: Record<string, string> = {
    "job-interstellar": "rule-interstellar",
    "job-dune": "rule-dune",
    "job-blade-runner-2049": "rule-blade-runner-2049",
    "job-past-lives": "rule-past-lives",
  };
  return {
    ...state,
    rules: [...state.rules.map((rule) => ({ ...rule, ...patches[rule.id] })), ...extra],
    jobs: state.jobs.map((job, index) =>
      owners[job.id]
        ? {
            ...job,
            ruleId: owners[job.id],
            trigger: "monitoring" as const,
            createdAt: now - (index + 1) * hour,
            ...(job.status === "failed" && {
              error: "The link from your debrid account expired before the download started.",
            }),
          }
        : job,
    ),
    history: state.history.map((entry) =>
      owners[entry.jobId]
        ? { ...entry, ruleId: owners[entry.jobId], trigger: "monitoring" as const }
        : entry,
    ),
    watchStates: [
      ...state.watchStates,
      { mediaId: "her", movieWatchedAt: now - 30 * day, episodes: [], updatedAt: now - 30 * day },
    ],
  };
}
