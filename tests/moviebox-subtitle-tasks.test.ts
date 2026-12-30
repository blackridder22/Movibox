/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dismissible,
  groupTasks,
  progressLine,
  repairNote,
  selectSubtitleTasks,
  subtitleProgress,
  subtitleActions,
  taskGroup,
  taskStateLabel,
  taskTitle,
  taskTone,
} from "../src/moviebox/subtitle-tasks.ts";

test("subtitle progress and deep links retain completed and hidden download tasks", () => {
  const tasks = ["done", "running", "retrying", "needs_attention", "canceled"].map((state, i) => ({
    id: `${i}:fr`,
    jobId: String(i),
    bundleId: i < 3 ? "season" : "other",
    language: "fr",
    message: "Fixture",
    state,
    nextCheckAt: 0,
  }));
  assert.deepEqual(subtitleProgress(tasks), { ready: 1, pending: 2, attention: 1, missing: 1 });
  assert.equal(selectSubtitleTasks(tasks, "bundle", "season").length, 3);
  assert.equal(selectSubtitleTasks(tasks, "library", "0")[0]?.state, "done");
  assert.deepEqual(selectSubtitleTasks(tasks, "job", "missing"), []);
  assert.equal(selectSubtitleTasks(tasks), tasks);
});

test("subtitle actions respect active tasks and provider cooldowns", () => {
  const task = {
    id: "1:fr",
    language: "fr",
    state: "needs_attention",
    message: "",
    nextCheckAt: 2000,
  };
  assert.equal(subtitleActions({ ...task, reason: "quota" }, 1000).retry, false);
  assert.equal(subtitleActions({ ...task, reason: "rate_limited" }, 1000).cooldown, 2000);
  assert.equal(subtitleActions({ ...task, reason: "quota" }, 3000).retry, true);
  assert.equal(subtitleActions({ ...task, state: "running" }).import, false);
  assert.equal(subtitleActions({ ...task, state: "done" }).retry, false);
  assert.equal(subtitleActions({ ...task, reason: "authentication" }).settings, true);
  assert.equal(subtitleActions({ ...task, reason: "file_missing" }).library, true);
});

const task = (state: string, extra: Record<string, unknown> = {}) => ({
  id: `${state}:en`,
  jobId: state,
  language: "en",
  message: "Fixture",
  state,
  nextCheckAt: 0,
  ...extra,
});

test("a search that is still looking is not shown as a problem", () => {
  for (const state of ["queued", "running", "retrying", "waiting"]) {
    assert.equal(taskGroup(task(state)), "looking");
    assert.equal(taskTone(task(state)), "info");
  }
  assert.equal(taskGroup(task("needs_attention")), "attention");
  assert.equal(taskTone(task("needs_attention")), "warning");
  assert.equal(taskGroup(task("not_found")), "missing");
  assert.equal(taskTone(task("not_found")), "info");
  assert.equal(taskGroup(task("canceled")), "missing");
  assert.equal(taskGroup(task("done")), "done");
  assert.equal(taskTone(task("done")), "success");
  // A state this version does not know is put with the ones that can be dismissed.
  assert.equal(taskGroup(task("something_new")), "missing");
  assert.equal(taskStateLabel(task("something_new")), "Stopped");
});

test("the summary line counts each kind once and stays quiet about nothing", () => {
  const tasks = ["waiting", "waiting", "needs_attention", "not_found", "done"].map((state, i) =>
    task(state, { id: `${i}:en` }),
  );
  assert.equal(progressLine(tasks), "1 needs you · 2 still looking · 1 not found · 1 saved");
  assert.equal(progressLine([task("done")]), "1 saved");
  assert.equal(progressLine([]), "");
  const groups = groupTasks(tasks);
  assert.deepEqual(
    [groups.attention.length, groups.looking.length, groups.missing.length, groups.done.length],
    [1, 2, 1, 1],
  );
});

test("every unfinished task has a way out, and a saved one is never dismissed", () => {
  const tasks = ["waiting", "needs_attention", "not_found", "done"].map((state) => task(state));
  assert.deepEqual(dismissible(tasks), ["waiting:en", "needs_attention:en", "not_found:en"]);
  assert.equal(subtitleActions(task("done")).dismiss, false);
  assert.equal(subtitleActions(task("waiting")).choose, true);
  assert.equal(subtitleActions(task("waiting")).retry, true);
  // Without the video there is nothing to add a subtitle to: the way out is Library.
  const gone = subtitleActions(task("needs_attention", { reason: "file_missing" }));
  assert.equal(gone.choose, false);
  assert.equal(gone.library, true);
  assert.equal(gone.dismiss, true);
});

test("a task is named after its video and episode", () => {
  assert.equal(
    taskTitle(task("done", { label: "Dark", season: 1, episodes: [4] })),
    "Dark · S01E04",
  );
  assert.equal(
    taskTitle(task("done", { label: "Dark", season: 2, episodes: [1, 2] })),
    "Dark · S02E01-E02",
  );
  assert.equal(taskTitle(task("done", { label: "Arrival", episodes: [] })), "Arrival");
  assert.equal(taskTitle(task("done")), "Downloaded video");
});

test("a monitor says in plain words what it did about subtitles for videos already on disk", () => {
  assert.equal(
    repairNote({ queued: 6, videos: 3, missing: 0 }),
    "Looking for 6 missing subtitles.",
  );
  assert.equal(
    repairNote({ queued: 1, videos: 1, missing: 2 }),
    "Looking for 1 missing subtitle. 2 video files could not be found on disk.",
  );
  assert.equal(
    repairNote({ queued: 0, videos: 4, missing: 1 }),
    "Your videos already have a subtitle search. 1 video file could not be found on disk.",
  );
  assert.equal(repairNote({ queued: 0, videos: 0, missing: 0 }), "");
});
