import { useState } from "react";
import { native } from "./backend";
import { changeJob } from "./model";
import { navigate } from "./routing";
import { notify, runBackend, updateDemo } from "./store";
import type { Job } from "./types";
import { Banner, Button, CheckBox, Confirm, Field, FolderChoice, Modal } from "./ui";

export function RemoveConfirm({
  ids,
  detail,
  onRemoved,
  onClose,
}: {
  ids: string[];
  detail?: string;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const [deletePartial, setDeletePartial] = useState(false);
  return (
    <Confirm
      title={`Remove ${ids.length === 1 ? "download" : "selected downloads"}?`}
      description={`${ids.length} queue ${ids.length === 1 ? "item will" : "items will"} be removed. Active work will be canceled; completed files and monitoring rules will be kept.`}
      confirm="Remove downloads"
      onClose={onClose}
      onConfirm={async () => {
        if (native) {
          try {
            for (const id of ids) await runBackend("job.remove", { id, deleteFile: deletePartial });
            onRemoved();
            navigate("downloads");
          } catch {
            /* The error is already visible. */
          }
          return;
        }
        updateDemo((s) => {
          const finishedAt =
            s.history.reduce((latest, entry) => Math.max(latest, entry.finishedAt), 1) + 60_000;
          const removed = s.jobs.filter((item) => ids.includes(item.id));
          return {
            ...s,
            jobs: s.jobs.filter((item) => !ids.includes(item.id)),
            history: [
              ...removed
                .filter((item) => item.status !== "failed")
                .map((item) => ({
                  id: `history-${item.id}-${finishedAt}`,
                  jobId: item.id,
                  mediaId: item.mediaId,
                  label: item.label,
                  status: "canceled" as const,
                  quality: item.quality,
                  provider: "TorBox",
                  destination: item.destination,
                  size: Number(((item.size * item.progress) / 100).toFixed(2)),
                  season: item.season,
                  episodes: item.episodes,
                  attempt: item.attempt ?? 1,
                  startedAt: item.createdAt ?? finishedAt - 10 * 60 * 1000,
                  finishedAt,
                  trigger: item.trigger ?? ("manual" as const),
                  ruleId: item.ruleId,
                  bundleId: item.bundleId,
                  fileExists: false,
                  events: ["info · Canceled and removed from Downloads", ...item.events],
                })),
              ...s.history,
            ],
          };
        });
        onRemoved();
        if (detail && ids.includes(detail)) navigate("downloads");
        notify(
          deletePartial
            ? "Demo jobs and partial-file references removed. No real files changed."
            : "Demo jobs canceled. Partial-file references retained.",
        );
      }}
    >
      <label className="row">
        <CheckBox
          checked={deletePartial}
          onChange={setDeletePartial}
          label="Delete incomplete files"
        />
        Also delete incomplete files
      </label>
    </Confirm>
  );
}

export function RetryConfirm({ job, onClose }: { job: Job; onClose: () => void }) {
  return (
    <Confirm
      title="Use a fresh source?"
      description={
        native
          ? "Request a fresh link for the saved source and resume its partial file when possible."
          : "The original link expired. The demo found a replacement release."
      }
      confirm="Retry with fresh source"
      danger={false}
      onClose={onClose}
      onConfirm={() => {
        updateDemo((s) => changeJob(s, job.id, "queued"));
        notify("Replacement source queued in the demo.");
      }}
    />
  );
}

export function DestinationModal({ job, onClose }: { job: Job; onClose: () => void }) {
  const [folder, setFolder] = useState(job.destination);
  return (
    <Modal
      title="Change destination"
      description="Choose where this download will be saved."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={async () => {
              if (native) {
                try {
                  await runBackend("job.destination", {
                    id: job.id,
                    destination: folder,
                  });
                  onClose();
                } catch {
                  /* Keep the destination form open on failure. */
                }
                return;
              }
              updateDemo((s) => ({
                ...s,
                jobs: s.jobs.map((j) => (j.id === job.id ? { ...j, destination: folder } : j)),
              }));
              onClose();
              notify("Download destination updated.");
            }}
          >
            Save destination
          </Button>
        </>
      }
    >
      <Field label="Save to">
        <FolderChoice value={folder} onChange={setFolder} />
      </Field>
      <Banner title={native ? "Transfer pauses while moving" : "Preview folder chooser"}>
        {native
          ? "Partial data moves with this download. The job stays paused until you resume it."
          : "No operating-system folders are created or changed."}
      </Banner>
    </Modal>
  );
}
