import { native } from "./backend";

/** A title the debrid account already holds, so its download starts at once. */
export type ReadyTitle = { mediaId: string; season?: number; quality: string };

const previewTitles: ReadyTitle[] = [
  { mediaId: "the-last-of-us", season: 2, quality: "4K · DV" },
  { mediaId: "silo", season: 2, quality: "4K" },
  { mediaId: "oppenheimer", quality: "4K" },
  { mediaId: "shogun", season: 1, quality: "4K · DV" },
  { mediaId: "blade-runner-2049", quality: "4K" },
  { mediaId: "andor", season: 2, quality: "1080p" },
];

// The backend can say whether one release is cached, but has no list of cached titles yet.
// Until it does, only the preview has the row.
export const readyTitles: ReadyTitle[] = native ? [] : previewTitles;
