/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Job } from "../src/moviebox/types.ts";
import { canceledNote, queuedNowWatched } from "../src/moviebox/watched-downloads.ts";

const job = (id: string, extra: Partial<Job>): Job =>
  ({
    id,
    mediaId: "film",
    label: id,
    quality: "1080p",
    size: 4,
    progress: 0,
    status: "queued",
    speed: 0,
    destination: "/Movies",
    episodes: [],
    season: 1,
    events: [],
    ...extra,
  }) as Job;

const ids = (jobs: Job[]) => jobs.map((item) => item.id);

test("marking a movie watched cancels only its downloads that have not started", () => {
  const jobs = [
    job("waiting", {}),
    job("window", { status: "scheduled" }),
    job("running", { status: "active" }),
    job("paused", { status: "paused" }),
    job("preparing", { status: "preparing" }),
    job("finished", { status: "completed" }),
    job("other", { mediaId: "another-film" }),
  ];
  assert.deepEqual(ids(queuedNowWatched(jobs, { mediaId: "film", watched: true })), [
    "waiting",
    "window",
  ]);
  assert.deepEqual(queuedNowWatched(jobs, { mediaId: "film", watched: false }), []);
  // A movie that was already marked watched is not marked again.
  const already = { mediaId: "film", episodes: [], movieWatchedAt: 1, updatedAt: 1 };
  assert.deepEqual(queuedNowWatched(jobs, { mediaId: "film", watched: true }, already), []);
});

test("a watched episode cancels its own download and spares packs it only partly covers", () => {
  const show = (id: string, season: number, episodes: number[]) =>
    job(id, { mediaId: "show", season, episodes });
  const jobs = [
    show("s2e1", 2, [1]),
    show("s2e2", 2, [2]),
    show("s2e3", 2, [3]),
    show("s1e2", 1, [2]),
    show("pack-2-3", 2, [2, 3]),
    show("pack-2-4", 2, [2, 4]),
  ];
  // Episode 1 was watched earlier; its download was queued on purpose afterwards.
  const earlier = {
    mediaId: "show",
    episodes: [{ season: 2, episode: 1, watchedAt: 1 }],
    updatedAt: 1,
  };
  const mark = { mediaId: "show", watched: true, season: 2, episodes: [1, 2, 3] };
  assert.deepEqual(ids(queuedNowWatched(jobs, mark, earlier)), ["s2e2", "s2e3", "pack-2-3"]);
  // A mark for the title as a whole never reaches episode downloads.
  assert.deepEqual(queuedNowWatched(jobs, { mediaId: "show", watched: true }), []);
});

test("the note counts what was canceled", () => {
  assert.equal(canceledNote(1), "1 queued download was canceled because you marked it watched.");
  assert.equal(
    canceledNote(3),
    "3 queued downloads were canceled because you marked them watched.",
  );
});
