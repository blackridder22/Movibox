import { mediaById } from "./model";
import { isWatching } from "./monitoring-rules";
import { rulesFor } from "./rule-defaults";
import { useSlice } from "./store";
import type { Media } from "./types";

/** The monitor a title already has: the one that is running, else any. */
export function useTitleRule(media: Media) {
  const found = rulesFor(useSlice("rules"), media, mediaById);
  return found.find(isWatching) ?? found[0];
}
