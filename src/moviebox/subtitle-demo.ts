import { languageName, type SubtitleCandidate, type SubtitleSearch } from "./subtitle-search.ts";
import type { SubtitleTask } from "./types.ts";

/** Subtitle tasks for the preview: one of each kind the real app can show. */
export function demoSubtitleTasks(now: number): SubtitleTask[] {
  const hour = 60 * 60 * 1000;
  return [
    {
      id: "job-past-lives:en",
      jobId: "job-past-lives",
      label: "Past Lives",
      language: "en",
      state: "done",
      message: "English subtitle saved · made for the same release",
      nextCheckAt: 0,
    },
    {
      id: "file-past-lives:fr",
      jobId: "file-past-lives",
      label: "Past Lives",
      language: "fr",
      state: "waiting",
      reason: "no_match",
      message: "No French subtitle for this video yet. MoviBox looks again by itself.",
      nextCheckAt: now + 3 * hour,
    },
    {
      id: "file-severance:en",
      jobId: "file-severance",
      label: "Severance",
      season: 1,
      episodes: [2],
      language: "en",
      state: "waiting",
      reason: "no_safe_match",
      message: "2 English subtitles found, but none is confirmed for this exact file.",
      nextCheckAt: now + 6 * hour,
    },
    {
      id: "file-dark:en",
      jobId: "file-dark",
      label: "Dark",
      season: 1,
      episodes: [4],
      language: "en",
      state: "not_found",
      reason: "no_match",
      message: "No English subtitle turned up in 14 days of looking.",
      nextCheckAt: 0,
    },
    {
      id: "file-dark:de",
      jobId: "file-dark",
      label: "Dark",
      season: 1,
      episodes: [5],
      language: "de",
      state: "needs_attention",
      reason: "file_missing",
      message: "The video file is no longer where MoviBox saved it.",
      nextCheckAt: 0,
    },
  ];
}

const releases: [suffix: string, candidate: Partial<SubtitleCandidate>][] = [
  ["1080p.WEB-DL.DDP5.1.H.264-DEMO", { match: "hash", trusted: true }],
  ["1080p.WEB-DL.DDP5.1.H.264-DEMO", { match: "release", origin: addon() }],
  ["1080p.WEB-DL.H.264-DEMO.HI", { match: "release", hearingImpaired: true }],
  ["720p.BluRay.x264-SAMPLE", { match: "title" }],
  ["2160p.WEB.H.265-SAMPLE", { match: "title", machineTranslated: true, origin: addon() }],
  ["1080p.WEB-DL-DEMO.FORCED", { match: "title", forced: true }],
];

function addon(): SubtitleCandidate["origin"] {
  return { id: "demo-addon", name: "Demo subtitle add-on", kind: "addon" };
}

/**
 * What Find subtitles shows in the preview. English starts with a saved subtitle, so replacing
 * and removing can be tried; nothing here comes from a real service.
 */
export function demoSubtitleSearch(
  label: string,
  languages: string[],
  series = false,
): SubtitleSearch {
  const stem = label.replace(/[^A-Za-z0-9]+/g, ".").replace(/^\.|\.$/g, "") || "Video";
  return {
    video: {
      label,
      file: `${stem}.1080p.WEB-DL.DDP5.1.H.264-DEMO.mkv`,
      missing: false,
      series,
      season: null,
      episodes: [],
    },
    ready: true,
    problems: [],
    sources: [
      {
        id: "opensubtitles",
        name: "OpenSubtitles",
        kind: "opensubtitles",
        state: "ok",
        found: 4 * languages.length,
      },
      { ...addon(), state: "ok", found: 2 * languages.length },
    ],
    languages: languages.map((language) => {
      const candidates = releases.map(([suffix, candidate], position) => ({
        id: `demo:${language}:${position}`,
        origin: { id: "opensubtitles", name: "OpenSubtitles", kind: "opensubtitles" as const },
        release: `${stem}.${suffix}`,
        language,
        match: "title" as const,
        hearingImpaired: false,
        machineTranslated: false,
        forced: false,
        tried: false,
        current: language === "en" && position === 0,
        ...candidate,
      }));
      const saved = candidates.find((candidate) => candidate.current);
      return {
        language,
        name: languageName(language),
        current: saved ? demoCurrent(saved, stem) : null,
        embedded: false,
        total: candidates.length,
        candidates,
      };
    }),
  };
}

function demoCurrent(candidate: SubtitleCandidate, stem: string) {
  return {
    file: `${stem}.1080p.WEB-DL.DDP5.1.H.264-DEMO.${candidate.language}.srt`,
    origin: candidate.origin.name,
    release: candidate.release,
    match: candidate.match,
    manual: true,
  };
}

/** The preview's stand-in for saving a candidate: only the list on screen changes. */
export function demoUse(search: SubtitleSearch, language: string, id: string): SubtitleSearch {
  const stem = search.video.file.replace(/\.1080p\..*$/, "");
  return {
    ...search,
    languages: search.languages.map((result) => {
      if (result.language !== language) return result;
      const candidates = result.candidates.map((candidate) => ({
        ...candidate,
        tried: candidate.tried || (candidate.current && candidate.id !== id),
        current: candidate.id === id,
      }));
      const saved = candidates.find((candidate) => candidate.current);
      return { ...result, candidates, current: saved ? demoCurrent(saved, stem) : null };
    }),
  };
}

/** The preview's stand-in for removing the saved subtitle of one language. */
export function demoRemove(search: SubtitleSearch, language: string): SubtitleSearch {
  return {
    ...search,
    languages: search.languages.map((result) =>
      result.language === language
        ? {
            ...result,
            current: null,
            candidates: result.candidates.map((candidate) => ({
              ...candidate,
              tried: candidate.tried || candidate.current,
              current: false,
            })),
          }
        : result,
    ),
  };
}
