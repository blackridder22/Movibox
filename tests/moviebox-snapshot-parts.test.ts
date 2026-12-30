/// <reference types="node" />
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
  SnapshotParts,
  changeRefresher,
  sameParts,
  withSpeeds,
} from "../src/moviebox/snapshot-parts.ts";
import type { Job } from "../src/moviebox/types.ts";

type Snapshot = { jobs: { id: string; receivedBytes: number }[]; history: { id: string }[] };

test("parts the backend leaves out keep the object they had before", () => {
  const parts = new SnapshotParts<Snapshot>();
  const first = parts.receive({
    jobs: [{ id: "a", receivedBytes: 1 }],
    history: [{ id: "h" }],
    revisions: { jobs: "1", history: "1" },
  });
  assert.deepEqual([...first.changed].sort(), ["history", "jobs"]);
  assert.deepEqual(parts.known, { jobs: "1", history: "1" });

  const progress = parts.receive({
    jobs: [{ id: "a", receivedBytes: 2 }],
    revisions: { jobs: "2", history: "1" },
  });
  assert.deepEqual([...progress.changed], ["jobs"]);
  assert.equal(progress.snapshot.history, first.snapshot.history);
  assert.equal(progress.snapshot.jobs[0]!.receivedBytes, 2);
  assert.deepEqual(parts.known, { jobs: "2", history: "1" });

  const idle = parts.receive({ revisions: { jobs: "2", history: "1" } });
  assert.equal(idle.changed.size, 0);
  assert.ok(sameParts(idle.snapshot, progress.snapshot));
});

test("a reply without revisions asks for everything next time", () => {
  const parts = new SnapshotParts<Snapshot>();
  parts.receive({ jobs: [], history: [], revisions: { jobs: "1", history: "1" } });
  parts.receive({ jobs: [] });
  assert.deepEqual(parts.known, {});
});

test("sameParts compares each key by identity", () => {
  const jobs: unknown[] = [];
  assert.ok(sameParts({ jobs, scenario: "normal" }, { jobs, scenario: "normal" }));
  assert.ok(!sameParts({ jobs, scenario: "normal" }, { jobs: [], scenario: "normal" }));
  assert.ok(!sameParts<Record<string, unknown>>({ jobs }, { jobs, logs: [] }));
});

const job = (patch: Partial<Job>): Job =>
  ({
    id: "a",
    mediaId: "m",
    label: "Title",
    status: "active",
    progress: 0,
    size: 1,
    speed: 0,
    quality: "1080p",
    destination: "Movies",
    season: 1,
    episodes: [],
    events: [],
    ...patch,
  }) as Job;

test("speed comes from the bytes received since the previous snapshot", () => {
  const before = [job({ receivedBytes: 1_000_000, updatedAt: 1000, speed: 3 })];
  const [moving] = withSpeeds([job({ receivedBytes: 6_000_000, updatedAt: 3000 })], before);
  assert.equal(moving!.speed, 2.5);
  // No newer write keeps the last speed while active, and anything else is not moving.
  const [stalled] = withSpeeds([job({ receivedBytes: 1_000_000, updatedAt: 1000 })], before);
  assert.equal(stalled!.speed, 3);
  const [paused] = withSpeeds(
    [job({ status: "paused", receivedBytes: 6_000_000, updatedAt: 3000 })],
    before,
  );
  assert.equal(paused!.speed, 0);
  const [fresh] = withSpeeds([job({ receivedBytes: 6_000_000, updatedAt: 3000 })], []);
  assert.equal(fresh!.speed, 0);
});

test("change events refresh once per burst, and not at all while the window is hidden", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let refreshes = 0;
  let hidden = false;
  const changed = changeRefresher(
    () => refreshes++,
    () => hidden,
  );
  // A download reports progress every 250 ms; each report arrives as its own event.
  for (let elapsed = 0; elapsed < 10_000; elapsed += 50) {
    if (elapsed % 250 === 0) changed();
    mock.timers.tick(50);
  }
  assert.equal(refreshes, 40);
  hidden = true;
  for (let elapsed = 0; elapsed < 10_000; elapsed += 50) {
    if (elapsed % 250 === 0) changed();
    mock.timers.tick(50);
  }
  assert.equal(refreshes, 40);
  mock.timers.reset();
});
