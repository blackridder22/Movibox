import { useState } from "react";
import { enqueue } from "./model";
import { navigate } from "./routing";
import { previewAddons, sourceSetup } from "./source-setup";
import { notify, updateDemo, useSlice } from "./store";
import { ActionGroup, Banner, Button, CheckBox, Modal } from "./ui";
import type { Media } from "./types";

/** The preview's stand-in for `BundleReview`: made-up coverage, and a demo job in the queue. */
export function DemoReview({
  media,
  season,
  episodes,
  destination,
  onClose,
  onMonitor,
}: {
  media: Media;
  season: number;
  episodes: number[];
  destination: string;
  onClose: () => void;
  onMonitor: (id: string, episodes: number[], season: number) => void;
}) {
  const [monitorMissing, setMonitorMissing] = useState(true);
  const { addons } = useSlice("preferences");
  const indexers = useSlice("indexers") ?? [];
  const noSource = sourceSetup({ addons: previewAddons(addons) }, indexers) === "none";
  const ready = noSource ? [] : episodes.filter((episode) => episode < 8);
  const unmatched = episodes.filter((episode) => !ready.includes(episode));
  const queue = () => {
    updateDemo((state) => {
      const result = enqueue(state, {
        mediaId: media.id,
        quality: "1080p · WEB-DL · English",
        size: ready.length * 2.6,
        destination,
        episodes: ready,
        season,
      });
      notify(result.added ? `${ready.length} episodes added to demo Downloads.` : result.reason!, {
        label: "View queue",
        run: () => navigate("downloads"),
      });
      return result.state;
    });
    onClose();
    if (unmatched.length && monitorMissing && !noSource) onMonitor(media.id, unmatched, season);
  };
  return (
    <Modal
      wide
      title="Review episode matches"
      description={`${media.title} · Season ${season}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Back</Button>
          <Button variant="primary" disabled={!ready.length} onClick={queue}>
            Queue {ready.length} ready episodes
          </Button>
        </>
      }
    >
      {noSource ? (
        <Banner title="No source set up" tone="warning">
          <p>
            MoviBox searches the add-ons and indexers you add, and none is set up to find downloads.
            Add one in Settings, then find sources again.
          </p>
          <ActionGroup align="start">
            <Button onClick={() => navigate("settings", "Sources & add-ons")}>Add a source</Button>
          </ActionGroup>
        </Banner>
      ) : (
        <Banner title={`${ready.length} ready · ${unmatched.length} not found`}>
          Demo coverage; no files are downloaded.
        </Banner>
      )}
      <div className="episode-matches">
        {episodes.map((episode) => (
          <div className="episode-match" key={episode}>
            <strong>Episode {episode}</strong>
            <small>{ready.includes(episode) ? "Ready" : "Not found"}</small>
          </div>
        ))}
      </div>
      {unmatched.length > 0 && !noSource && (
        <label className="row">
          <CheckBox
            label="Monitor the episodes that were not found"
            checked={monitorMissing}
            onChange={setMonitorMissing}
          />
          Monitor the episodes that were not found
        </label>
      )}
    </Modal>
  );
}
