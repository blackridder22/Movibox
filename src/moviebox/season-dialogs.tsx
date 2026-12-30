import { native } from "./backend";
import { BundleReview } from "./bridge";
import { EpisodeSources } from "./episode-sources";
import { Presence } from "./motion";
import type { SeasonSelection } from "./season-selection";
import { DemoReview } from "./series-review";
import type { Media } from "./types";

/** The dialogs of a series page: every source of one episode, and the check before a download. */
export function SeasonDialogs({
  media,
  selection,
  onMonitor,
}: {
  media: Media;
  selection: SeasonSelection;
  onMonitor: (id: string, episodes?: number[], season?: number) => void;
}) {
  const { season, sourcesFor, review, method, destination } = selection;
  return (
    <>
      <Presence>
        {sourcesFor && (
          <EpisodeSources
            key={`sources-${season}-${sourcesFor.episode}`}
            media={media}
            season={season}
            episode={sourcesFor.episode}
            title={sourcesFor.title}
            destination={destination}
            onClose={() => selection.setSourcesFor(undefined)}
            onMonitor={() => onMonitor(media.id, [sourcesFor.episode], season)}
          />
        )}
      </Presence>
      <Presence>
        {review &&
          (native ? (
            <BundleReview
              key="bundle"
              media={media}
              season={season}
              episodes={review}
              method={method}
              destination={destination}
              onClose={selection.closeReview}
              onMonitor={onMonitor}
            />
          ) : (
            <DemoReview
              key="demo-review"
              media={media}
              season={season}
              episodes={review}
              destination={destination}
              onClose={selection.closeReview}
              onMonitor={onMonitor}
            />
          ))}
      </Presence>
    </>
  );
}
