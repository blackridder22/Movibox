import { Compass, Copy, ExternalLink, FolderOpen, Trash2, Warning } from "./icons";
import { handheld } from "./device";
import { finishedLabel, parseEvent, sourceLabel, statusLabel } from "./history-entries";
import { catalog, mediaById } from "./model";
import { navigate } from "./routing";
import { Details, InspectorArt, KeyRow, PickList, SectionHead } from "./stage";
import { notify } from "./store";
import { SubtitleButton } from "./subtitles";
import type { DownloadHistoryEntry } from "./types";
import { Banner, Button, IconButton } from "./ui";

async function copyError(error: string) {
  try {
    await navigator.clipboard.writeText(error);
    notify("Error copied.");
  } catch {
    notify("Clipboard unavailable.");
  }
}

function WhatHappened({ entry }: { entry: DownloadHistoryEntry }) {
  return (
    <>
      <SectionHead>What happened</SectionHead>
      <Details
        rows={[
          ["Added", finishedLabel(entry.startedAt)],
          [statusLabel[entry.status], finishedLabel(entry.finishedAt)],
        ]}
      />
      {entry.events.length ? (
        <PickList
          items={entry.events.map((event, index) => {
            const { tone, message } = parseEvent(event);
            return {
              key: `${index}-${event}`,
              icon: <i className={`dot ${tone}`} />,
              label: (
                <>
                  {tone !== "idle" && <span className="sr-only">{tone}: </span>}
                  {message}
                </>
              ),
            };
          })}
        />
      ) : (
        <p className="muted">No detailed activity was retained for this attempt.</p>
      )}
    </>
  );
}

/** The right-hand pane for one download attempt: what happened, where it went, what to do next. */
export function HistoryInspector({
  entry,
  hasRule,
  onFile,
  onRemove,
  onClose,
}: {
  entry: DownloadHistoryEntry;
  hasRule: boolean;
  onFile: (action: "open" | "reveal") => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const media = mediaById(entry.mediaId);
  const known = catalog.includes(media);
  const openTitle = () => navigate("discover", entry.mediaId);
  return (
    <>
      <div className="inspector-scroll history-inspector">
        <InspectorArt
          media={media}
          title={entry.label === media.title ? undefined : entry.label}
          onExpand={known ? openTitle : undefined}
          expandLabel="Open in Discover"
          onClose={onClose}
        />
        <div key={entry.id} className="drawer-content inspector-body swap">
          {entry.status === "failed" && (
            <div className="info-card error">
              <b>
                <Warning size={14} />
                Download failed
              </b>
              <span>{entry.error || "The transfer ended before the file was completed."}</span>
            </div>
          )}
          {!entry.fileExists && entry.status === "completed" && (
            <Banner title="File unavailable" tone="warning">
              The history record remains, but the downloaded file is no longer at its saved path.
            </Banner>
          )}
          <WhatHappened entry={entry} />
          <SectionHead>Details</SectionHead>
          <Details
            rows={[
              ["Source", entry.quality || "Source details unavailable"],
              ["Provider", entry.provider || "Direct"],
              [entry.status === "completed" ? "Saved to" : "Save to", entry.destination],
              ["Size", entry.size ? `${entry.size} GB` : "—"],
              ["Attempt", entry.attempt],
              [
                "Started by",
                <>
                  {sourceLabel(entry)}
                  {hasRule && (
                    <button
                      type="button"
                      className="history-link"
                      onClick={() => navigate("monitoring", entry.ruleId)}
                    >
                      View rule
                    </button>
                  )}
                </>,
              ],
            ]}
          />
          {entry.error && (
            <KeyRow
              trailing={
                <IconButton label="Copy error" onClick={() => void copyError(entry.error!)}>
                  <Copy size={14} />
                </IconButton>
              }
            >
              <span className="mono" title={entry.error}>
                {entry.error}
              </span>
            </KeyRow>
          )}
        </div>
      </div>
      <div className="inspector-foot">
        {entry.fileExists ? (
          <>
            <Button variant="primary" className="button-lg" onClick={() => onFile("open")}>
              <ExternalLink size={16} />
              Open file
            </Button>
            {!handheld && (
              <IconButton label="Reveal in folder" onClick={() => onFile("reveal")}>
                <FolderOpen size={17} />
              </IconButton>
            )}
            {entry.status === "completed" && (
              <SubtitleButton
                id={entry.jobId}
                video={entry.label}
                series={!!entry.episodes.length}
              />
            )}
          </>
        ) : (
          <Button variant="primary" className="button-lg" disabled={!known} onClick={openTitle}>
            <Compass size={16} />
            Find in Discover
          </Button>
        )}
        <IconButton label="Remove record" onClick={onRemove}>
          <Trash2 size={17} />
        </IconButton>
      </div>
    </>
  );
}
