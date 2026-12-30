/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { demoArrival, demoArrivalSteps, listedAgo, liveSearch } from "../src/moviebox/deadeye.ts";
import { demoSourceReport } from "../src/moviebox/demo-sources.ts";
import { defaultPreferences } from "../src/moviebox/model.ts";
import {
  describeSource,
  failureLine,
  originNotes,
  type Source,
  type SourceSearchReport,
} from "../src/moviebox/source-rows.ts";

const title = { id: "demo-1", title: "Night Train", year: "2024" };
const finished = () => demoSourceReport(title, { ...defaultPreferences, provider: true });

const source = (extra: Partial<Source>): Source => ({
  id: "s1",
  name: "4K · Alpha",
  quality: "4K",
  size: 12,
  cached: false,
  availability: "Not checked yet",
  verification: "unverified",
  origin: { id: "alpha", name: "Alpha", kind: "addon" },
  ...extra,
});

const report = (extra: Partial<SourceSearchReport>): SourceSearchReport => ({
  requestId: "r",
  startedAt: 0,
  finishedAt: 0,
  state: "matches",
  summary: "",
  sources: [],
  providers: [],
  warnings: [],
  ...extra,
});

test("a search lists releases as soon as one source has answered", () => {
  const waiting = liveSearch(undefined, true);
  assert.deepEqual(
    [waiting.waiting, waiting.shown, waiting.asking],
    [true, undefined, "Asking your sources…"],
  );
  const partial = report({
    state: "searching",
    partial: true,
    pending: ["Beta"],
    summary: "1 release so far. Still asking Beta.",
    sources: [source({})],
  });
  const running = liveSearch({ partial }, true);
  assert.equal(running.waiting, false);
  assert.equal(running.shown, partial);
  // Notes about what each source did are written once the search has finished.
  assert.equal(running.report, undefined);
  assert.equal(running.asking, "1 release so far. Still asking Beta.");
  const done = report({ sources: [source({})] });
  const ended = liveSearch({ result: done, partial }, false);
  assert.deepEqual(
    [ended.shown, ended.report, ended.asking, ended.waiting],
    [done, done, "", false],
  );
});

test("a release says when the account is still being asked and when it is from an earlier search", () => {
  const checking = describeSource(source({ checking: true }));
  assert.deepEqual([checking.state, checking.stateLabel], ["checking", "Checking…"]);
  // A direct link is never checked with the account.
  assert.equal(
    describeSource(source({ checking: true, direct: true, cached: true })).state,
    "direct",
  );
  assert.equal(describeSource(source({})).listed, "");
  assert.equal(
    describeSource(source({ remembered: Date.now() - 2 * 3_600_000 - 5_000 })).listed,
    "2 hours ago",
  );
  assert.deepEqual(
    [0, 59_000, 60_000, 26 * 3_600_000, 49 * 3_600_000].map((elapsed) => listedAgo(0, elapsed)),
    ["a moment ago", "a moment ago", "1 minute ago", "1 day ago", "2 days ago"],
  );
});

test("a source that did not answer says what stands in for it, and the library says what it holds", () => {
  const failed = report({
    sources: [source({ remembered: Date.now() - 3 * 3_600_000 })],
    providers: [
      {
        id: "alpha",
        kind: "addon",
        name: "Alpha",
        status: "failed",
        received: 0,
        accepted: 0,
        rejected: {},
        message: "Service returned HTTP 503",
        remembered: 1,
        rememberedAt: Date.now() - 3 * 3_600_000,
      },
      {
        id: "library",
        kind: "library",
        name: "TorBox library",
        status: "searched",
        received: 2,
        accepted: 2,
        rejected: {},
        message: "2 already in your library",
      },
      {
        id: "beta",
        kind: "indexer",
        name: "Beta",
        status: "searching",
        received: 0,
        accepted: 0,
        rejected: {},
        message: "Asking…",
      },
    ],
  });
  const stood = "Showing the 1 release it listed 3 hours ago.";
  assert.equal(
    failureLine(failed),
    `Alpha could not be searched: it is having problems right now. ${stood}`,
  );
  const [alpha, library, beta] = originNotes(failed);
  assert.equal(alpha!.line, `Could not be searched: it is having problems right now. ${stood}`);
  assert.deepEqual(
    [library!.kind, library!.line, library!.tone],
    ["Already in your debrid account", "2 releases of this title already in your account", "ok"],
  );
  assert.deepEqual([beta!.line, beta!.tone], ["Still being asked.", "idle"]);
});

test("the preview's search arrives one source after the other", () => {
  const full = finished();
  assert.equal(full.providers.length, 3);
  const start = demoArrival(full, 0);
  assert.deepEqual([start.state, start.partial, start.sources.length], ["searching", true, 0]);
  assert.equal(start.summary, "Asking Demo add-on, Demo indexer and Demo public search…");
  assert.ok(start.providers.every((provider) => provider.status === "searching"));

  const first = demoArrival(full, 1, false);
  assert.ok(first.sources.length > 0);
  assert.ok(first.sources.every((row) => row.origin!.id === "demo-addon"));
  // A direct link needs no answer from the account; the others wait for it.
  assert.ok(first.sources.some((row) => row.checking));
  assert.ok(first.sources.every((row) => !row.direct || !row.checking));
  assert.deepEqual(first.pending, ["Demo indexer", "Demo public search"]);
  assert.match(
    first.summary,
    /^\d+ releases? so far\. Still asking Demo indexer and Demo public search\.$/,
  );
  assert.deepEqual(
    first.providers.map((provider) => provider.status),
    ["searched", "searching", "searching"],
  );
  assert.ok(demoArrival(full, 1).sources.every((row) => !row.checking));

  // Once every source has answered the report is the finished one, untouched.
  assert.equal(demoArrival(full, 3), full);
  const last = demoArrivalSteps.at(-1)!;
  assert.equal(last.answered, full.providers.length);
  assert.ok(
    demoArrivalSteps.every((step, index, steps) => !index || step.after > steps[index - 1]!.after),
  );
  // A search with nothing to show is not staged.
  const offline = demoSourceReport(title, { ...defaultPreferences, provider: true }, "offline");
  assert.equal(demoArrival(offline, 0), offline);
});
