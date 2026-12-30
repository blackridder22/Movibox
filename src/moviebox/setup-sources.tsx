import { useState, type ReactNode } from "react";
import { native } from "./backend";
import { CheckCircle2, Plus, Warning } from "./icons";
import { IndexerDialog } from "./indexer-settings";
import { Presence } from "./motion";
import { EnterAction } from "./setup-action";
import { downloadSources, previewAddons } from "./source-setup";
import { AddSource } from "./sources-settings";
import { useSlice } from "./store";
import { Button, Tabs } from "./ui";

const kinds = [
  { value: "addon", label: "Stream add-on" },
  { value: "indexer", label: "Prowlarr or Jackett" },
];

/** The names of the sources a search would ask right now. */
export function useDownloadSources() {
  const preferences = useSlice("preferences");
  const indexers = useSlice("indexers");
  return downloadSources(
    native ? preferences : { addons: previewAddons(preferences.addons) },
    indexers,
  );
}

/**
 * Setup step 2. A debrid account downloads but does not search, so the user adds at least one
 * source here: a stream add-on by its link, or an indexer from Prowlarr or Jackett.
 */
export function SourceStep({
  onNext,
  paused,
  actions,
}: {
  onNext: () => void;
  paused: boolean;
  actions: ReactNode;
}) {
  const sources = useDownloadSources();
  const [kind, setKind] = useState("addon");
  const [indexer, setIndexer] = useState(false);
  const ready = sources.length > 0;
  return (
    <>
      <div className={`launch-sources ${ready ? "ready" : ""}`} role="status">
        {ready ? <CheckCircle2 size={18} /> : <Warning size={18} />}
        <span>
          <b>{ready ? "Ready to search" : "Nothing to search yet"}</b>
          <small>
            {ready
              ? sources.join(", ")
              : "Until you add a source, searches and monitors find nothing."}
          </small>
        </span>
      </div>
      <Tabs segmented value={kind} onChange={setKind} items={kinds} />
      <div className="launch-source-form">
        {kind === "addon" ? (
          <AddSource onDone={() => {}} quiet={ready} />
        ) : (
          <>
            <p>
              Prowlarr and Jackett search many indexers for you. Add the Torznab address of each
              indexer MoviBox should search, with the API key of your Prowlarr or Jackett.
            </p>
            <Button variant={ready ? "secondary" : "primary"} onClick={() => setIndexer(true)}>
              <Plus size={15} />
              Add Prowlarr or Jackett
            </Button>
          </>
        )}
      </div>
      <div className="launch-foot">
        {actions}
        {ready ? (
          <EnterAction paused={paused || indexer} onAction={onNext}>
            Continue
          </EnterAction>
        ) : (
          <Button className="button-lg" onClick={onNext}>
            Continue without a source
          </Button>
        )}
      </div>
      <Presence>
        {indexer && <IndexerDialog key="Indexer" onClose={() => setIndexer(false)} />}
      </Presence>
    </>
  );
}
