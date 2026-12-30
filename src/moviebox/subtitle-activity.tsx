import "./subtitles.css";
import { useMemo, useState } from "react";
import { backend, native } from "./backend";
import { Presence } from "./motion";
import { leaveTo, navigate, routeParam, useRoute } from "./routing";
import { refreshBackend, updateDemo, useSlice } from "./store";
import { SubtitlePanel } from "./subtitle-panel";
import { languageName } from "./subtitle-search";
import {
  dismissible,
  groupTasks,
  progressLine,
  selectSubtitleTasks,
  subtitleActions,
  subtitleGroups,
  subtitleProgress,
  taskGroup,
  taskStateLabel,
  taskTitle,
} from "./subtitle-tasks";
import { type SubtitleTask } from "./types";
import { ActionGroup, Banner, Button, Drawer, Empty } from "./ui";

// One shared list keeps the memoized views below from recomputing while there are no tasks.
const noTasks: SubtitleTask[] = [];
const page = 50;

export function viewSubtitleTasks(target?: string, id?: string) {
  navigate("downloads", "subtitles", target && id ? { target, id } : undefined);
}

/** Puts tasks away for good. In the preview only the sample list changes. */
async function dismiss(ids: string[]) {
  if (!native) {
    updateDemo((state) => ({
      ...state,
      subtitleTasks: state.subtitleTasks?.filter((task) => !ids.includes(task.id)),
    }));
    return;
  }
  await backend("subtitles.dismiss", { ids });
  await refreshBackend(true);
}

const when = (time: number) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(time);

type Choice = { id: string; label?: string; series: boolean; language: string };

/**
 * Find subtitles as opened from a list of tasks. The list owns the panel, not the task's card:
 * saving or removing a subtitle moves or removes the card, and the panel with its result must
 * stay on screen.
 */
export function useSubtitleChoice() {
  const [choice, setChoice] = useState<Choice | null>(null);
  return {
    choose: (task: SubtitleTask) =>
      setChoice({
        id: task.jobId ?? task.id.slice(0, task.id.lastIndexOf(":")),
        label: task.label,
        series: !!task.episodes?.length,
        language: task.language,
      }),
    panel: (
      <Presence>
        {choice && (
          <SubtitlePanel key="subtitle-panel" {...choice} onClose={() => setChoice(null)} />
        )}
      </Presence>
    ),
  };
}

export function SubtitleActivity() {
  const subtitleTasks = useSlice("subtitleTasks") ?? noTasks;
  const route = useRoute();
  const target = routeParam("target");
  const id = routeParam("id");
  const groups = useMemo(
    () => groupTasks(selectSubtitleTasks(subtitleTasks, target, id)),
    [subtitleTasks, target, id],
  );
  const total = subtitleGroups.reduce((sum, group) => sum + groups[group.id].length, 0);
  const { choose, panel } = useSubtitleChoice();
  return (
    <>
      {route.detail === "subtitles" && (
        <Drawer inspector title="Subtitles" onClose={() => leaveTo("downloads")}>
          <div className="drawer-content">
            <p className="muted">
              MoviBox looks for subtitles in the background after a download finishes, and keeps
              looking for two weeks. A missing subtitle never stops or fails a download.
            </p>
            {id && (
              <ActionGroup align="start">
                <span className="muted">
                  Showing one{" "}
                  {target === "bundle" ? "season" : target === "rule" ? "monitor" : "video"}.
                </span>
                <Button onClick={() => viewSubtitleTasks()}>Show all</Button>
              </ActionGroup>
            )}
            {!total && (
              <Empty
                title="Nothing to show"
                description="Choose Find subtitles on a downloaded video or season to look for some."
              />
            )}
            {subtitleGroups.map(
              (group) =>
                groups[group.id].length > 0 && (
                  <TaskGroup
                    key={group.id}
                    title={group.title}
                    note={group.note}
                    tasks={groups[group.id]}
                    clearable={group.id === "attention" || group.id === "missing"}
                    onChoose={choose}
                  />
                ),
            )}
          </div>
        </Drawer>
      )}
      {panel}
    </>
  );
}

function TaskGroup({
  title,
  note,
  tasks,
  clearable,
  onChoose,
}: {
  title: string;
  note: string;
  tasks: SubtitleTask[];
  clearable: boolean;
  onChoose: (task: SubtitleTask) => void;
}) {
  const [limit, setLimit] = useState(page);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clear = async () => {
    setBusy(true);
    setError("");
    try {
      await dismiss(dismissible(tasks));
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="subtitle-task-group" aria-label={title}>
      <header>
        <div>
          <h3>
            {title} · {tasks.length}
          </h3>
          {note && <p>{note}</p>}
        </div>
        {clearable && (
          <Button variant="ghost" disabled={busy} busy={busy} onClick={() => void clear()}>
            Dismiss all
          </Button>
        )}
      </header>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {tasks.slice(0, limit).map((task) => (
        <SubtitleTaskCard key={task.id} task={task} onChoose={onChoose} />
      ))}
      {tasks.length > limit && (
        <Button onClick={() => setLimit((value) => value + page)}>
          Show {Math.min(page, tasks.length - limit)} more
        </Button>
      )}
    </section>
  );
}

export function SubtitleOverview() {
  const subtitleTasks = useSlice("subtitleTasks") ?? noTasks;
  const counts = useMemo(() => subtitleProgress(subtitleTasks), [subtitleTasks]);
  // Saved subtitles alone are not news, so the line appears only while something is open.
  if (!counts.attention && !counts.pending && !counts.missing) return null;
  return (
    <Banner title="Subtitles" tone={counts.attention ? "warning" : "info"}>
      <p role="status">{progressLine(subtitleTasks)}</p>
      <Button onClick={() => viewSubtitleTasks()}>View subtitles</Button>
    </Banner>
  );
}

/**
 * One language of one video: where the search stands and the ways out. `compact` leaves out the
 * video's name, for places that are already about that video.
 */
export function SubtitleTaskCard({
  task,
  compact = false,
  onChoose,
}: {
  task: SubtitleTask;
  compact?: boolean;
  /** Opens Find subtitles for this task's video; see `useSubtitleChoice`. */
  onChoose: (task: SubtitleTask) => void;
}) {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const actions = subtitleActions(task);
  const group = taskGroup(task);
  const name = languageName(task.language);
  const video = task.jobId ?? task.id.slice(0, task.id.lastIndexOf(":"));
  const run = async (action: "retry" | "dismiss") => {
    setBusy(action);
    setError("");
    setNote("");
    try {
      if (action === "dismiss") await dismiss([task.id]);
      else if (native) {
        await backend("subtitles.retry", { id: task.id });
        await refreshBackend(true);
      } else setNote("Preview only. The desktop app would look again now.");
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className={`subtitle-task ${group}`}>
      <div className="subtitle-task-head">
        <strong>{compact ? name : `${taskTitle(task)} · ${name}`}</strong>
        <span
          className={`tag ${group === "attention" ? "tag-warning" : group === "done" ? "tag-primary" : ""}`}
        >
          {taskStateLabel(task)}
        </span>
      </div>
      <p>{task.message}</p>
      {actions.cooldown ? (
        <p className="muted">The source accepts requests again around {when(actions.cooldown)}.</p>
      ) : (
        ["retrying", "waiting"].includes(task.state) &&
        task.nextCheckAt > 0 && <p className="muted">Next look: {when(task.nextCheckAt)}.</p>
      )}
      {group !== "done" && (
        <ActionGroup align="start">
          {actions.settings && (
            <Button
              onClick={() =>
                navigate(
                  "settings",
                  task.reason === "provider_unavailable" ? "Sources & add-ons" : "Subtitles",
                )
              }
            >
              Open settings
            </Button>
          )}
          {actions.library && (
            <Button onClick={() => navigate("library", video)}>Find the video in Library</Button>
          )}
          {actions.choose && <Button onClick={() => onChoose(task)}>Choose a subtitle…</Button>}
          {!["queued", "running"].includes(task.state) && (
            <Button
              disabled={!!busy || !actions.retry}
              busy={busy === "retry"}
              onClick={() => void run("retry")}
            >
              Look again now
            </Button>
          )}
          <Button
            variant="ghost"
            disabled={!!busy}
            busy={busy === "dismiss"}
            aria-label={`Dismiss ${name} subtitles for ${taskTitle(task)}`}
            onClick={() => void run("dismiss")}
          >
            Dismiss
          </Button>
        </ActionGroup>
      )}
      {note && (
        <p role="status" className="muted">
          {note}
        </p>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
    </div>
  );
}
