import { native } from "./backend";
import { handheld } from "./device";
import type { SpeedReading } from "./download-readings";
import {
  amounts,
  percent,
  primaryAction,
  qualityLine,
  splitDestination,
  statusLabel,
  statusText,
  timeLeft,
} from "./download-status";
import { FolderOpen, Pause, Play, RefreshCw, Warning, X } from "./icons";
import { catalog, mediaById } from "./model";
import { navigate } from "./routing";
import { BigNumber, Details, Facts, InspectorArt, PickList, SectionHead, Spark } from "./stage";
import { demoHandoff, runBackend } from "./store";
import { FindSubtitles, VideoSubtitles } from "./subtitles";
import type { Job } from "./types";
import { ActionGroup, Banner, Button } from "./ui";

const primaryButtons = {
  pause: { label: "Pause", icon: <Pause size={16} /> },
  resume: { label: "Resume", icon: <Play size={16} /> },
  start: { label: "Start now", icon: <Play size={16} /> },
  retry: { label: "Retry", icon: <RefreshCw size={16} /> },
  open: { label: "Play", icon: <Play size={16} /> },
  reveal: { label: "Reveal file", icon: <FolderOpen size={16} /> },
};

function addedLabel(value?: number) {
  if (!value) return "—";
  const today = new Date(value).toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(today ? {} : { dateStyle: "medium" }),
    timeStyle: "short",
  }).format(value);
}

function LastMinute({ job, readings }: { job: Job; readings: SpeedReading[] }) {
  const speeds = readings.flatMap((reading) => reading.jobs[job.id] ?? []);
  const peak = Math.max(0, ...speeds);
  if (job.status !== "active" || speeds.length < 2 || !peak) return null;
  return (
    <>
      <SectionHead note={`Peak ${peak} MB/s`}>Last minute</SectionHead>
      <Spark tall values={speeds.slice(-32)} />
    </>
  );
}

function Waiting({ job, jobs }: { job: Job; jobs: Job[] }) {
  const waiting = jobs.filter((item) => item.status === "queued" && item.id !== job.id);
  if (!waiting.length) return null;
  return (
    <>
      {/* The snapshot leaves out queue priority, so with several waiting the next one is unknown. */}
      <SectionHead note={waiting.length > 3 ? `${waiting.length} waiting` : undefined}>
        {native && waiting.length > 1 ? "Also waiting" : "Up next"}
      </SectionHead>
      <PickList
        items={waiting.slice(0, 3).map((item) => ({
          key: item.id,
          icon: <i className="dot idle" />,
          label: `${item.label} · waiting for a slot`,
          value: item.size ? `${item.size.toFixed(1)} GB` : undefined,
        }))}
      />
    </>
  );
}

function CloudNotice({ cloud }: { cloud: NonNullable<Job["cloud"]> }) {
  return (
    <Banner title={`${cloud.provider} preparation`}>
      {cloud.message} · {cloud.progress.toFixed(1)}% in cloud
      <p>
        Last checked:{" "}
        {cloud.lastCheckedAt ? new Date(cloud.lastCheckedAt).toLocaleTimeString() : "Not yet"}. Next
        check:{" "}
        {cloud.nextCheckAt ? new Date(cloud.nextCheckAt).toLocaleTimeString() : "When needed"}.
      </p>
    </Banner>
  );
}

function JobDetails({ job }: { job: Job }) {
  const { folder, file, format } = splitDestination(job.destination);
  const rows: [string, string, boolean?][] = [
    ["Source", job.quality || "Unknown"],
    ["Provider", native ? job.provider || job.cloud?.provider || "Direct" : "TorBox · demo"],
    [job.status === "completed" ? "Saved to" : "Saving to", folder],
  ];
  if (file) rows.push(["File", file, true]);
  if (format || !native) rows.push(["Format", format ?? "MKV"]);
  rows.push(["Status", statusLabel(job.status)]);
  return <Details rows={rows} />;
}

/** The right-hand pane for one download: how far along it is, where it goes, what comes next. */
export function DownloadInspector({
  job,
  jobs,
  readings,
  onPrimary,
  onCancel,
  onClose,
}: {
  job: Job;
  jobs: Job[];
  readings: SpeedReading[];
  onPrimary: () => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const { done, total } = amounts(job);
  const moving = job.status === "active";
  const measured = moving || job.status === "paused" || job.status === "completed";
  const waiting = ["queued", "scheduled", "preparing"].includes(job.status);
  const primary = primaryButtons[primaryAction(job)];
  const listed = catalog.some((item) => item.id === job.mediaId);
  return (
    <>
      <div className="inspector-scroll">
        <InspectorArt
          media={mediaById(job.mediaId)}
          title={job.label}
          subtitle={qualityLine(job)}
          onExpand={listed ? () => navigate("discover", job.mediaId) : undefined}
          expandLabel="Open title in Discover"
          onClose={onClose}
          closeLabel="Close download details"
        />
        <div className="drawer-content inspector-body swap">
          <BigNumber
            value={measured ? percent(job) : statusLabel(job.status)}
            note={
              job.progress || job.receivedBytes
                ? total
                  ? `${done} of ${total} GB`
                  : `${done} GB received`
                : total && `${total} GB`
            }
          />
          <div
            className={`progress ${job.status === "paused" ? "muted" : "primary-text"} ${moving && job.speed > 0 ? "moving" : ""}`}
            role="progressbar"
            aria-label={`${job.label} progress`}
            aria-valuenow={Math.floor(job.progress)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${job.progress}%` }} />
          </div>
          <Facts
            items={[
              ["Speed", moving ? `${job.speed} MB/s` : "—"],
              ["Time left", timeLeft(job)],
              [waiting ? "Added" : "Started", addedLabel(job.createdAt)],
              ["Attempt", job.attempt ?? 1],
            ]}
          />
          {job.status === "failed" && (
            <div className="info-card error">
              <b>
                <Warning size={15} />
                Download failed
              </b>
              <span>
                {native
                  ? statusText(job)
                  : "The source link expired. Retry with a fresh source to continue this demo job."}
              </span>
            </div>
          )}
          <LastMinute job={job} readings={readings} />
          <JobDetails job={job} />
          {job.cloud && <CloudNotice cloud={job.cloud} />}
          {job.status === "completed" && (
            <ActionGroup align="start">
              <FindSubtitles
                target="job"
                id={job.id}
                video={job.label}
                series={!!job.episodes?.length}
              />
              {/* On a phone the main button already plays: it has no folder to show. */}
              {!handheld && (
                <Button
                  title="Open this video in your default media player"
                  onClick={() => {
                    if (native) void runBackend("job.open", { id: job.id }).catch(() => {});
                    else demoHandoff("Open downloaded file");
                  }}
                >
                  <Play size={15} />
                  Play
                </Button>
              )}
            </ActionGroup>
          )}
          <VideoSubtitles id={job.id} />
          <Waiting job={job} jobs={jobs} />
          {!!job.events.length && (
            <>
              <SectionHead>Activity</SectionHead>
              <div className="activity">
                {job.events.map((event, index) => (
                  <div key={`${index}-${event}`}>
                    <span className="dot" />
                    <span>{event}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="inspector-foot">
        <Button className="button-lg" onClick={onPrimary}>
          {primary.icon}
          {primary.label}
        </Button>
        {job.status !== "completed" && (
          <Button variant="ghost" className="button-lg danger-text" onClick={onCancel}>
            <X size={15} />
            Cancel
          </Button>
        )}
      </div>
    </>
  );
}
