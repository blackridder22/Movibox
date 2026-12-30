import { Download } from "./icons";
import { handheld } from "./device";
import { Presence } from "./motion";
import { SearchNotes, SourceCard, SourceList, SourceStatus, SourceWarnings } from "./source-list";
import { SectionHead } from "./stage";
import { PrepareConfirm, useSourceDownload } from "./title-download";
import { Button, Field, FolderChoice, Modal } from "./ui";
import type { Media } from "./types";

/** Every source for one episode, for when the user wants to pick the release themselves. */
export function EpisodeSources({
  media,
  season,
  episode,
  title,
  destination,
  onClose,
  onMonitor,
}: {
  media: Media;
  season: number;
  episode: number;
  title: string;
  destination: string;
  onClose: () => void;
  onMonitor: () => void;
}) {
  const download = useSourceDownload(media, {
    target: { season, episode },
    folder: destination,
    onQueued: onClose,
  });
  const { rows, release, search } = download;
  const code = `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
  return (
    <Modal
      wide
      title={`Sources for ${code}`}
      description={[media.title, title].filter(Boolean).join(" · ")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button
            variant="primary"
            disabled={!download.ready}
            busy={download.busy}
            onClick={download.start}
          >
            <Download size={15} />
            Download
            {release?.size ? (
              <span className="mono button-detail">{release.size.toFixed(1)} GB</span>
            ) : null}
          </Button>
        </>
      }
    >
      <div className="stack">
        <SourceStatus
          download={download}
          onMonitor={() => {
            onClose();
            onMonitor();
          }}
        />
        <SourceWarnings download={download} />
        {!search.loading && rows.length > 0 && (
          <SourceList
            rows={rows}
            chosen={release?.id}
            onChoose={download.choose}
            label={`Source for ${code}`}
          />
        )}
        {!search.loading && release && (
          <>
            <SectionHead>{release.best ? "Best match" : "Chosen source"}</SectionHead>
            <SourceCard row={release} />
            {!handheld && (
              <Field label="Save to">
                <FolderChoice value={download.destination} onChange={download.setDestination} />
              </Field>
            )}
          </>
        )}
        {!search.loading && search.report && <SearchNotes report={search.report} />}
      </div>
      <Presence>
        {download.confirm && <PrepareConfirm key="Confirm" download={download} />}
      </Presence>
    </Modal>
  );
}
