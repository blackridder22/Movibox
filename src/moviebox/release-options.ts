// The quality and audio choices offered wherever a release is asked for. The desktop engine reads
// the same labels.
import { qualityHeight } from "./upgrades.ts";

export const qualityOptions = [
  "4K or better",
  "1080p or better",
  "1080p only",
  "720p or better",
  "720p only",
  "Any quality",
];

export const languageOptions = [
  "Original language",
  "English",
  "French",
  "Spanish",
  "German",
  "Italian",
  "Portuguese",
  "Japanese",
  "Korean",
  "Chinese",
  "Hindi",
  "Any language",
];

export const audioHint =
  "Original language is the language the title was made in. Releases that do not state a language count as original.";

/** The list with the saved value kept in it, for a value chosen before the list changed. */
export const withCurrent = (options: string[], value: string) =>
  !value || options.includes(value) ? options : [value, ...options];

/**
 * One step down from a quality: the next lower resolution "or better", then "Any quality".
 * Nothing is below "Any quality" or a label that states no resolution.
 */
export function lowerQuality(quality: string) {
  const height = qualityHeight(quality);
  if (height > 1080) return "1080p or better";
  if (height > 720) return "720p or better";
  return height ? "Any quality" : undefined;
}
