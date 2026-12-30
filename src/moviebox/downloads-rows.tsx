import type { ReactNode } from "react";
import { native } from "./backend";
import { handheld } from "./device";
import {
  amounts,
  percent,
  primaryAction,
  qualityLine,
  statusText,
  timeLeft,
} from "./download-status";
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  FolderOpen,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  Warning,
  X,
} from "./icons";
import { mediaById } from "./model";
import { usePhone } from "./phone";
import { navigate } from "./routing";
import { ListRow, RowActions, RowMain, RowProgress } from "./stage";
import { demoHandoff, runBackend } from "./store";
import { BundleHealth, SubtitleButton } from "./subtitles";
import type { Bundle, DownloadHistoryEntry, Job } from "./types";
import { Actions, Button, CheckBox, IconButton, type MenuAction } from "./ui";

const actionLabels = {
  open: "Play",
  pause: "Pause",
  retry: "Retry",
  reveal: "Reveal",
  resume: "Start",
  start: "Start",
};

function RowStatus({
  icon,
  tone = "",
  children,
}: {
  icon: ReactNode;
  tone?: string;
  children: string;
}) {
  return (
    <div className={`list-row-status ${tone}`} title={children}>
      {icon}
      <span>{children}</span>
    </div>
  );
}

function statusIcon(job: Job) {
  if (job.status === "failed") return <Warning size={14} />;
  if (job.status === "preparing") return <LoaderCircle size={13} />;
  if (job.status === "scheduled") return <Calendar size={13} />;
  return <Clock3 size={13} />;
}

function JobProgress({ job }: { job: Job }) {
  if (job.status !== "active" && job.status !== "paused")
    return (
      <RowStatus icon={statusIcon(job)} tone={job.status === "failed" ? "error" : ""}>
        {[statusText(job), job.size ? `${job.size} GB` : ""].filter(Boolean).join(" · ")}
      </RowStatus>
    );
  const { done, total } = amounts(job);
  const left = timeLeft(job);
  return (
    <>
      <RowProgress
        value={job.progress}
        label={`${job.label} progress`}
        idle={job.status === "paused"}
        left={total ? `${done} / ${total} GB` : `${done} GB`}
        right={
          job.status === "paused"
            ? "Paused"
            : `${job.speed} MB/s${left === "—" ? "" : ` · ${left} left`}`
        }
      />
      <span className="list-row-percent">{percent(job)}</span>
    </>
  );
}

export function JobRow({
  job,
  open,
  checked,
  onCheck,
  onPrimary,
  onRemove,
  items,
  picking = false,
}: {
  job: Job;
  open: boolean;
  checked: boolean;
  /** Rows are being picked on the phone: a tap anywhere on the row picks it. */
  picking?: boolean;
  onCheck: (checked: boolean) => void;
  onPrimary: () => void;
  onRemove: () => void;
  items: MenuAction[];
}) {
  const action = primaryAction(job);
  const label = `${actionLabels[action]} ${job.label}`;
  const phone = usePhone();
  return (
    <ListRow selected={open || (picking && checked)}>
      <span className="list-row-select">
        <CheckBox label={`Select ${job.label}`} checked={checked} onChange={onCheck} />
      </span>
      <RowMain
        title={job.label}
        subtitle={qualityLine(job)}
        poster={mediaById(job.mediaId).poster ?? ""}
        label={picking ? `${checked ? "Leave out" : "Pick"} ${job.label}` : `View ${job.label}`}
        onOpen={() => (picking ? onCheck(!checked) : navigate("downloads", job.id))}
      />
      <JobProgress job={job} />
      <RowActions>
        {action === "retry" ? (
          <Button aria-label={label} onClick={onPrimary}>
            <RefreshCw size={14} />
            Retry
          </Button>
        ) : (
          <IconButton label={label} onClick={onPrimary}>
            {action === "pause" ? <Pause size={16} /> : <Play size={16} />}
          </IconButton>
        )}
        {/* On the phone removing is in the menu, which leaves room for the title. */}
        {!phone && (
          <IconButton label={`Remove ${job.label}`} onClick={onRemove}>
            <X size={16} />
          </IconButton>
        )}
        <Actions label={`Actions for ${job.label}`} items={items} />
      </RowActions>
    </ListRow>
  );
}

/** A season pack: its heading and controls, with the pack's files kept together under it. */
export function BundleGroup({
  bundle,
  jobs,
  collapsed,
  onToggle,
  items,
  children,
}: {
  bundle: Bundle;
  jobs: Job[];
  collapsed: boolean;
  onToggle: () => void;
  items: MenuAction[];
  children: ReactNode;
}) {
  const saved = jobs.filter((job) => job.status === "completed").length;
  const missing = bundle.unresolved.length;
  return (
    <div className="download-bundle">
      <div className="download-bundle-head">
        <button
          type="button"
          className="download-bundle-toggle"
          aria-expanded={!collapsed}
          onClick={onToggle}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          <span>
            <strong>
              {bundle.title} · Season {bundle.season}
            </strong>
            <small>
              {saved}/{jobs.length} files saved · {bundle.sourceCount}{" "}
              {bundle.sourceCount === 1 ? "source" : "sources"}
              {missing
                ? ` · ${missing} ${missing === 1 ? "episode" : "episodes"} not included`
                : ""}
            </small>
          </span>
        </button>
        <Actions label={`Manage ${bundle.title} bundle`} items={items} />
      </div>
      <BundleHealth bundle={bundle} />
      {!collapsed && <div className="row-list">{children}</div>}
    </div>
  );
}

function fileAction(entry: DownloadHistoryEntry, action: "open" | "reveal") {
  if (native) void runBackend(`history.${action}`, { id: entry.id }).catch(() => {});
  else demoHandoff(action === "open" ? "Open downloaded file" : "Reveal downloaded file");
}

export function FinishedRow({ entry }: { entry: DownloadHistoryEntry }) {
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(entry.finishedAt);
  return (
    <ListRow>
      <RowMain
        title={entry.label}
        subtitle={entry.quality || "Source details unavailable"}
        poster={mediaById(entry.mediaId).poster ?? ""}
        label={`View ${entry.label} in History`}
        onOpen={() => navigate("history", entry.id)}
      />
      <RowStatus
        icon={
          entry.fileExists ? (
            <CheckCircle2 size={14} className="primary-text" />
          ) : (
            <Warning size={14} />
          )
        }
      >
        {[
          entry.fileExists ? "In Library" : "File no longer at its saved path",
          entry.size ? `${entry.size} GB` : "",
          time,
        ]
          .filter(Boolean)
          .join(" · ")}
      </RowStatus>
      <RowActions>
        <IconButton
          label={`Open ${entry.label}`}
          disabled={!entry.fileExists}
          onClick={() => fileAction(entry, "open")}
        >
          <Play size={16} />
        </IconButton>
        {!handheld && (
          <IconButton
            label={`Reveal ${entry.label} in folder`}
            disabled={!entry.fileExists}
            onClick={() => fileAction(entry, "reveal")}
          >
            <FolderOpen size={16} />
          </IconButton>
        )}
        {entry.fileExists && (
          <SubtitleButton id={entry.jobId} video={entry.label} series={!!entry.episodes.length} />
        )}
      </RowActions>
    </ListRow>
  );
}
