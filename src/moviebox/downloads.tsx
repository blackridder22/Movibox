import { useState, type CSSProperties } from "react";
import { native } from "./backend";
import { handheld, worded } from "./device";
import {
  useDiskSpace,
  useSpeedReadings,
  type DiskSpace,
  type SpeedReading,
} from "./download-readings";
import { primaryAction, queueOrder, statusLabel } from "./download-status";
import { DestinationModal, RemoveConfirm, RetryConfirm } from "./downloads-dialogs";
import { DownloadInspector } from "./downloads-inspector";
import { BundleGroup, FinishedRow, JobRow } from "./downloads-rows";
import { Pause, Play, Trash2 } from "./icons";
import { changeJob } from "./model";
import { Presence } from "./motion";
import { usePhone } from "./phone";
import { PhoneSelectBar } from "./phone-select";
import { leaveTo, navigate } from "./routing";
import { SearchTasks } from "./searches";
import { GroupLabel, Meter, Pips, Spark, StageBar, Stat, Stats } from "./stage";
import { demoHandoff, notify, runBackend, updateDemo, useSlice } from "./store";
import { SubtitleActivity, SubtitleOverview } from "./subtitle-activity";
import type { Bundle, Job, JobStatus, Preparation } from "./types";
import { ActionGroup, Button, CheckBox, Drawer, Empty, Tabs, type MenuAction } from "./ui";
import "./downloads.css";

const alwaysShown: JobStatus[] = ["active", "queued", "paused", "failed"];
const shownWhenUsed: JobStatus[] = ["preparing", "scheduled"];

type Entry = { status: JobStatus; job: Job } | { status: JobStatus; bundle: Bundle; files: Job[] };

/** Loose downloads by status. A season pack stays whole, listed where its busiest file belongs. */
function groupEntries(jobs: Job[], bundles: Bundle[] = []) {
  const placed = new Set<string>();
  const entries = jobs.flatMap((job): Entry[] => {
    const bundle = bundles.find((item) => item.id === job.bundleId);
    if (!bundle) return [{ status: job.status, job }];
    if (placed.has(bundle.id)) return [];
    placed.add(bundle.id);
    const files = jobs.filter((item) => item.bundleId === bundle.id);
    const status = queueOrder.find((item) => files.some((file) => file.status === item));
    return [{ status: status ?? job.status, bundle, files }];
  });
  return queueOrder
    .map((status) => ({ status, entries: entries.filter((entry) => entry.status === status) }))
    .filter((group) => group.entries.length);
}

function DownloadStats({
  jobs,
  slotLimit,
  readings,
  disk,
}: {
  jobs: Job[];
  slotLimit: string;
  readings: SpeedReading[];
  disk?: DiskSpace;
}) {
  const active = jobs.filter((j) => j.status === "active");
  const speed = active.reduce((n, j) => n + j.speed, 0);
  const slots = Math.max(parseInt(slotLimit, 10) || 1, active.length);
  const { size, remaining } = sizes(jobs);
  const free = disk && disk.free / 1e9;
  return (
    <div className="download-stats">
      <Stats>
        <Stat label="Speed now" value={speed.toFixed(1)} unit="MB/s">
          {readings.length > 1 && <Spark values={readings.slice(-24).map((r) => r.total)} />}
        </Stat>
        <Stat label="Download slots" value={active.length} unit={`of ${slots} in use`}>
          <Pips total={slots} on={active.length} />
        </Stat>
        {disk && free !== undefined ? (
          <Stat
            label={worded("Disk space", "Phone storage")}
            value={`${free.toFixed(free < 100 ? 1 : 0)} GB`}
            unit="free"
          >
            <Meter value={1 - disk.free / disk.total} />
          </Stat>
        ) : (
          <Stat
            label="Left to download"
            value={remaining.toFixed(1)}
            unit={`of ${size.toFixed(1)} GB`}
          >
            <Meter tone="primary" value={size ? 1 - remaining / size : 0} />
          </Stat>
        )}
      </Stats>
    </div>
  );
}

function sizes(jobs: Job[]) {
  return {
    size: jobs.reduce((n, j) => n + j.size, 0),
    remaining: jobs.reduce((n, j) => n + (j.size * (100 - j.progress)) / 100, 0),
  };
}

function Preparations({ items }: { items: Preparation[] }) {
  if (!items.length) return null;
  const control = (id: string, action: string) =>
    void runBackend("bundle.wait.control", { id, action }).catch(() => {});
  return (
    <div className="stack">
      {items.map((p) => (
        <div className="settings-card" key={p.id}>
          <div className="row">
            <div className="spacer">
              <strong>
                {p.title} · Season {p.season}
              </strong>
              <p className={p.state === "needs_attention" ? "error" : "muted"}>{p.message}</p>
            </div>
            <ActionGroup>
              <Button onClick={() => control(p.id, p.state === "waiting" ? "pause" : "retry")}>
                {p.state === "waiting" ? "Pause" : "Resume / retry"}
              </Button>
              <Button onClick={() => control(p.id, "cancel")}>Cancel preparation</Button>
            </ActionGroup>
          </div>
        </div>
      ))}
    </div>
  );
}

export function Downloads({ detail }: { detail?: string }) {
  const allJobs = useSlice("jobs");
  const history = useSlice("history");
  const preferences = useSlice("preferences");
  const scenario = useSlice("scenario");
  const bundles = useSlice("bundles");
  const preparations = useSlice("preparations");
  const [tab, setTab] = useState("all");
  const [collapsedBundles, setCollapsedBundles] = useState<string[]>([]);
  const [bundleBusy, setBundleBusy] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const phone = usePhone();
  const [pickMode, setPicking] = useState(false);
  const [cancel, setCancel] = useState<string[] | null>(null);
  const [retry, setRetry] = useState<Job | null>(null);
  const [destination, setDestination] = useState<Job | null>(null);
  const readings = useSpeedReadings();
  const today = new Date().toDateString();
  const finished = history
    .filter(
      (entry) =>
        entry.status === "completed" && new Date(entry.finishedAt).toDateString() === today,
    )
    .sort((a, b) => b.finishedAt - a.finishedAt);
  const disk = useDiskSpace(preferences.folder, finished.length);
  const queueJobs = allJobs.filter((j) => !["completed", "canceled"].includes(j.status));
  // A download that finishes while it is open stays open, with its file actions.
  const job = allJobs.find((j) => j.id === detail && j.status !== "canceled");
  const active = queueJobs.filter((j) => j.status === "active");
  const { size, remaining } = sizes(queueJobs);
  const empty = scenario === "empty";
  const jobs = empty ? [] : queueJobs.filter((j) => tab === "all" || j.status === tab);
  const groups = groupEntries(jobs, bundles);
  const chosen = selected.filter((id) => jobs.some((j) => j.id === id));
  // The phone picks rows in a mode of its own; on desktop a row's checkbox shows on hover.
  const picking = phone && pickMode && jobs.length > 0;
  const stopPicking = () => {
    setPicking(false);
    setSelected([]);
  };
  const showFinished = tab === "all" && !empty && finished.length > 0;
  const waitingForSource = preparations?.some((p) => p.state === "waiting");
  const count = (status: JobStatus) => queueJobs.filter((j) => j.status === status).length;
  const bundleAction = async (id: string, action: string) => {
    setBundleBusy(id);
    try {
      await runBackend("bundle.control", { id, action });
    } catch {
      /* runBackend shows errors */
    } finally {
      setBundleBusy("");
    }
  };
  const change = (id: string, status: JobStatus) => updateDemo((s) => changeJob(s, id, status));
  const runPrimary = (j: Job) => {
    if (j.status === "completed") {
      if (native)
        void runBackend(handheld ? "job.open" : "job.reveal", { id: j.id }).catch(() => {});
      else demoHandoff(worded("Reveal downloaded file", "Open downloaded file"));
      return;
    }
    if (native) {
      const action =
        j.status === "active" || j.status === "preparing"
          ? "job.pause"
          : j.status === "failed"
            ? "job.retry"
            : "job.resume";
      void runBackend(action, { id: j.id }).catch(() => {});
      return;
    }
    if (j.status === "active") change(j.id, "paused");
    else if (j.status === "failed") setRetry(j);
    else if (j.status === "preparing")
      notify(
        "Demo source is still preparing. Use the row menu to simulate preparation completing.",
      );
    else change(j.id, "active");
  };
  const finish = (j: Job) => {
    updateDemo((s) => {
      const finishedAt =
        s.history.reduce((latest, entry) => Math.max(latest, entry.finishedAt), j.updatedAt ?? 1) +
        60_000;
      return {
        ...s,
        jobs: s.jobs.filter((x) => x.id !== j.id),
        history: [
          {
            id: `history-${j.id}-${finishedAt}`,
            jobId: j.id,
            mediaId: j.mediaId,
            label: j.label,
            status: "completed",
            quality: j.quality,
            provider: "TorBox",
            destination: j.destination,
            size: j.size,
            season: j.season,
            episodes: j.episodes,
            attempt: j.attempt ?? 1,
            startedAt: j.createdAt ?? finishedAt - 10 * 60 * 1000,
            finishedAt,
            trigger: j.trigger ?? "manual",
            ruleId: j.ruleId,
            bundleId: j.bundleId,
            fileExists: true,
            events: ["info · Demo transfer completed", ...j.events],
          },
          ...s.history,
        ],
        library: s.library.some((f) => f.mediaId === j.mediaId && f.quality === j.quality)
          ? s.library
          : [
              ...s.library,
              {
                id: `file-${j.id}`,
                mediaId: j.mediaId,
                quality: j.quality.split(" · ")[0]!,
                size: j.size,
                missing: false,
                episodes: j.episodes,
                season: j.season,
                path: j.destination,
              },
            ],
      };
    });
    notify("Demo transfer completed and added to Library.");
  };
  const items = (j: Job): MenuAction[] => [
    { label: "View details", run: () => navigate("downloads", j.id) },
    {
      label:
        primaryAction(j) === "pause"
          ? "Pause"
          : primaryAction(j) === "open"
            ? "Play"
            : j.status === "failed"
              ? "Find fresh source"
              : "Start now",
      run: () => runPrimary(j),
    },
    {
      label: "Move to top",
      disabled: j.status === "active",
      run: () =>
        native
          ? void runBackend("job.prioritize", { id: j.id }).catch(() => {})
          : updateDemo((s) => ({ ...s, jobs: [j, ...s.jobs.filter((x) => x.id !== j.id)] })),
    },
    ...(!handheld ? [{ label: "Change destination", run: () => setDestination(j) }] : []),
    ...(!native
      ? [
          {
            label: j.status === "preparing" ? "Demo: source ready" : "Demo: complete transfer",
            run: () => (j.status === "preparing" ? change(j.id, "queued") : finish(j)),
          },
        ]
      : []),
    {
      label: j.status === "active" ? "Cancel and remove" : "Remove from Downloads",
      run: () => setCancel([j.id]),
      danger: true,
    },
  ];
  const bundleItems = (bundle: Bundle, files: Job[]): MenuAction[] => [
    {
      label: "Pause bundle",
      disabled: !!bundleBusy,
      run: () => void bundleAction(bundle.id, "pause"),
    },
    {
      label: "Resume bundle",
      disabled: !!bundleBusy,
      run: () => void bundleAction(bundle.id, "resume"),
    },
    {
      label: "Retry failed files",
      disabled: !!bundleBusy,
      run: () => void bundleAction(bundle.id, "retry"),
    },
    {
      label: "Cancel unfinished files",
      disabled: !!bundleBusy || files.every((item) => item.status === "completed"),
      run: () =>
        setCancel(files.filter((item) => item.status !== "completed").map((item) => item.id)),
    },
  ];
  const pauseOrResumeAll = () => {
    updateDemo((s) => ({
      ...s,
      jobs: s.jobs.map((j) =>
        active.length && j.status === "active"
          ? { ...j, status: "paused", speed: 0 }
          : !active.length && j.status === "paused"
            ? { ...j, status: "queued" }
            : j,
      ),
    }));
    notify(
      active.length
        ? native
          ? "Transfers paused."
          : "All demo transfers paused."
        : "Paused transfers returned to the queue.",
    );
  };
  const pauseSelected = () => {
    updateDemo((s) => ({
      ...s,
      jobs: s.jobs.map((j) =>
        chosen.includes(j.id) && j.status !== "completed"
          ? { ...j, status: "paused", speed: 0 }
          : j,
      ),
    }));
    setSelected([]);
  };
  const row = (j: Job) => (
    <JobRow
      key={j.id}
      job={j}
      open={j.id === detail}
      checked={selected.includes(j.id)}
      picking={picking}
      onCheck={(checked) =>
        setSelected((ids) => (checked ? [...ids, j.id] : ids.filter((id) => id !== j.id)))
      }
      onPrimary={() => runPrimary(j)}
      onRemove={() => setCancel([j.id])}
      items={items(j)}
    />
  );
  return (
    <>
      <section className="page downloads-page">
        <StageBar title="Downloads">
          {chosen.length && !phone ? (
            <>
              <strong className="download-selected">{chosen.length} selected</strong>
              <Button onClick={pauseSelected}>Pause selected</Button>
              <Button onClick={() => setCancel(chosen)}>Remove selected</Button>
              <Button variant="ghost" onClick={() => setSelected([])}>
                Clear selection
              </Button>
            </>
          ) : (
            <Tabs
              segmented
              value={tab}
              onChange={(value) => {
                setTab(value);
                stopPicking();
              }}
              items={[
                { value: "all", label: "All", count: queueJobs.length },
                ...[
                  ...alwaysShown,
                  ...shownWhenUsed.filter((status) => count(status) || tab === status),
                ].map((status) => ({
                  value: status,
                  label: statusLabel(status),
                  count: count(status),
                })),
              ]}
            />
          )}
          <span className="spacer" />
          <span className="preview-pill">{native ? "Live activity" : "Demo activity"}</span>
          <Button variant="ghost" onClick={pauseOrResumeAll}>
            {active.length ? <Pause size={14} /> : <Play size={14} />}
            {active.length ? "Pause all" : "Resume all"}
          </Button>
        </StageBar>
        <DownloadStats
          jobs={queueJobs}
          slotLimit={preferences.concurrency}
          readings={readings}
          disk={disk}
        />
        <SearchTasks />
        <SubtitleOverview />
        <Preparations
          items={(preparations ?? []).filter((p) => !["queued", "canceled"].includes(p.state))}
        />
        {!jobs.length && (
          <Empty
            title={waitingForSource ? "Waiting for source files" : "No downloads here"}
            description={
              waitingForSource
                ? "Verified files will appear here after cloud metadata is ready."
                : "Find a movie or series and add it to your queue."
            }
          >
            <Button variant="primary" onClick={() => navigate("discover")}>
              Discover titles
            </Button>
          </Empty>
        )}
        {(groups.length > 0 || showFinished) && (
          <div
            className={`download-rows enter ${chosen.length || picking ? "selecting" : ""} ${picking ? "picking" : ""}`}
            style={{ "--i": 2 } as CSSProperties}
          >
            {groups.length > 0 && (
              <div className="download-list-tools">
                {disk && (
                  <span>
                    {remaining.toFixed(1)} of {size.toFixed(1)} GB left
                  </span>
                )}
                {phone && !picking ? (
                  <button type="button" className="phone-text-key" onClick={() => setPicking(true)}>
                    Select
                  </button>
                ) : (
                  <label>
                    Select all
                    <CheckBox
                      label="Select all visible downloads"
                      checked={chosen.length === jobs.length}
                      indeterminate={chosen.length > 0 && chosen.length !== jobs.length}
                      onChange={(checked) => setSelected(checked ? jobs.map((j) => j.id) : [])}
                    />
                  </label>
                )}
              </div>
            )}
            {groups.map((group) => (
              <section key={group.status}>
                <GroupLabel>{statusLabel(group.status)}</GroupLabel>
                <div className="row-list">
                  {group.entries.map((entry) => {
                    if ("job" in entry) return row(entry.job);
                    const { bundle, files } = entry;
                    const all = allJobs.filter((item) => item.bundleId === bundle.id);
                    const collapsed = collapsedBundles.includes(bundle.id);
                    return (
                      <BundleGroup
                        key={bundle.id}
                        bundle={bundle}
                        jobs={all}
                        collapsed={collapsed}
                        onToggle={() =>
                          setCollapsedBundles((ids) =>
                            collapsed ? ids.filter((id) => id !== bundle.id) : [...ids, bundle.id],
                          )
                        }
                        items={bundleItems(bundle, all)}
                      >
                        {files.map(row)}
                      </BundleGroup>
                    );
                  })}
                </div>
              </section>
            ))}
            {showFinished && (
              <section>
                <GroupLabel>Finished today</GroupLabel>
                <div className="row-list">
                  {finished.map((entry) => (
                    <FinishedRow key={entry.id} entry={entry} />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </section>
      {picking && (
        <PhoneSelectBar onDone={stopPicking}>
          <button
            type="button"
            className="phone-cap phone-bar-main"
            disabled={!chosen.length}
            onClick={() => {
              pauseSelected();
              setPicking(false);
            }}
          >
            <Pause size={16} />
            Pause {chosen.length || ""}
          </button>
          <button
            type="button"
            className="phone-cap phone-bar-main"
            disabled={!chosen.length}
            onClick={() => setCancel(chosen)}
          >
            <Trash2 size={16} />
            Remove {chosen.length || ""}
          </button>
        </PhoneSelectBar>
      )}
      <SubtitleActivity />
      <Presence>
        {job && (
          <Drawer key="Drawer" bare title={job.label} onClose={() => leaveTo("downloads")}>
            <DownloadInspector
              key={job.id}
              job={job}
              jobs={queueJobs}
              readings={readings}
              onPrimary={() => runPrimary(job)}
              onCancel={() => setCancel([job.id])}
              onClose={() => leaveTo("downloads")}
            />
          </Drawer>
        )}
      </Presence>
      <Presence>
        {cancel && (
          <RemoveConfirm
            key="Confirm"
            ids={cancel}
            detail={detail}
            onRemoved={stopPicking}
            onClose={() => setCancel(null)}
          />
        )}
      </Presence>
      <Presence>
        {retry && <RetryConfirm key="Confirm" job={retry} onClose={() => setRetry(null)} />}
      </Presence>
      <Presence>
        {destination && (
          <DestinationModal key="Modal" job={destination} onClose={() => setDestination(null)} />
        )}
      </Presence>
    </>
  );
}
