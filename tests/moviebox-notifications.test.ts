/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createDemoState, defaultPreferences } from "../src/moviebox/model.ts";
import { demoNotifications } from "../src/moviebox/notification-demo.ts";
import {
  destination,
  newestFirst,
  testFeedback,
  unreadCount,
  unreadLabel,
  whenLabel,
  type TestAnswer,
} from "../src/moviebox/notifications.ts";
import type { AppNotification } from "../src/moviebox/types.ts";

const minute = 60 * 1000;
const hour = 60 * minute;
const note = (
  id: string,
  page: AppNotification["target"]["page"],
  target: string,
  extra: Partial<AppNotification> = {},
): AppNotification => ({
  id,
  at: 1000,
  kind: "ready",
  title: "Ready to watch",
  body: "Arrival is in your library.",
  target: { page, id: target },
  read: false,
  ...extra,
});

test("the list is newest first and counts what is unread", () => {
  const items = [
    note("a", "library", "x", { at: 10 }),
    note("b", "library", "x", { at: 30, read: true }),
    note("c", "library", "x", { at: 20 }),
  ];
  assert.deepEqual(
    newestFirst(items).map((item) => item.id),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    items.map((item) => item.id),
    ["a", "b", "c"],
    "the stored order is left alone",
  );
  assert.equal(unreadCount(items), 2);
  assert.equal(unreadCount([]), 0);
  assert.equal(unreadLabel(3), "3");
  assert.equal(unreadLabel(9), "9");
  assert.equal(unreadLabel(10), "9+");
});

test("the time of an entry reads as a person would say it", () => {
  const now = new Date(2026, 4, 14, 15, 0).getTime();
  assert.equal(whenLabel(now - 20 * 1000, now), "Just now");
  assert.equal(whenLabel(now - 5 * minute, now), "5 min ago");
  assert.equal(whenLabel(now - 59 * minute, now), "59 min ago");
  assert.match(whenLabel(now - 3 * hour, now), /^Today, /);
  assert.match(whenLabel(now - 20 * hour, now), /^Yesterday, /);
  const older = whenLabel(now - 5 * 24 * hour, now);
  assert.doesNotMatch(older, /Today|Yesterday|ago/);
  assert.match(older, /2026/);
});

test("every example in the preview is about something the preview really has", () => {
  const state = createDemoState();
  const items = state.notifications ?? [];
  assert.ok(items.length >= 6);
  assert.ok(unreadCount(items) > 0 && unreadCount(items) < items.length);
  for (const kind of ["ready", "failed", "upgraded", "attention", "found", "stale"])
    assert.ok(
      items.some((item) => item.kind === kind),
      `an example of ${kind}`,
    );
  for (const item of items) {
    const place = destination(item, state);
    assert.equal(place.page, item.target.page, item.body);
    assert.equal(place.detail, item.target.id, item.body);
    assert.equal(place.gone, undefined, item.body);
    assert.doesNotMatch(`${item.title} ${item.body}`, /!|:\/\/|\\|\/Users|~\//);
  }
  assert.equal(new Set(items.map((item) => item.id)).size, items.length);
});

test("the examples say what the monitors they point at say", () => {
  const state = createDemoState();
  const about = (id: string) => {
    const item = demoNotifications(0).find((entry) => entry.target.id === id)!;
    return { item, rule: state.rules.find((rule) => rule.id === id)! };
  };
  const attention = about("rule-foundation");
  assert.equal(attention.rule.resultCode, "needs_provider");
  assert.ok(attention.item.body.endsWith(attention.rule.result!));
  assert.equal(about("rule-dune").rule.resultCode, "found");
  const stale = about("rule-dark");
  assert.equal(stale.rule.resultCode, "searching");
  assert.ok(stale.item.body.endsWith(stale.rule.outcome!.reason!));
});

test("an entry leads to its download, file or monitor", () => {
  const state = createDemoState();
  assert.deepEqual(destination(note("n", "downloads", "job-dune"), state), {
    page: "downloads",
    detail: "job-dune",
  });
  assert.deepEqual(destination(note("n", "library", "file-dune"), state), {
    page: "library",
    detail: "file-dune",
  });
  assert.deepEqual(destination(note("n", "monitoring", "rule-dune"), state), {
    page: "monitoring",
    detail: "rule-dune",
  });
});

test("an entry about something that is gone still leads somewhere honest", () => {
  const state = createDemoState();
  const record = state.history.find((entry) => entry.jobId)!;
  const jobs = state.jobs.filter((job) => job.id !== record.jobId);
  // The download left the list but History still has it.
  assert.deepEqual(destination(note("n", "downloads", record.jobId!), { ...state, jobs }), {
    page: "history",
    detail: record.id,
  });
  // The file was removed from the library: History, with a note saying so.
  assert.deepEqual(destination(note("n", "library", record.jobId!), { ...state, jobs }), {
    page: "history",
    detail: record.id,
    gone: "This file is no longer in your library.",
  });
  assert.deepEqual(destination(note("n", "library", "nothing"), state), {
    page: "library",
    gone: "This file is no longer in your library.",
  });
  assert.deepEqual(destination(note("n", "downloads", "nothing"), state), {
    page: "downloads",
    gone: "This download is no longer in the list.",
  });
  assert.deepEqual(destination(note("n", "monitoring", "nothing"), state), {
    page: "monitoring",
    gone: "This monitor no longer exists.",
  });
  // A canceled download is no longer shown in Downloads.
  const canceled = state.jobs.map((job) =>
    job.id === "job-dune" ? { ...job, status: "canceled" as const } : job,
  );
  assert.equal(
    destination(note("n", "downloads", "job-dune"), { ...state, jobs: canceled }).detail,
    undefined,
  );
});

const mac: TestAnswer = {
  system: "macOS",
  where: "System Settings › Notifications › MoviBox",
  canOpen: true,
  confirms: false,
  sent: true,
  problem: null,
};

test("a test notification is never called shown when the system did not say so", () => {
  const handed = testFeedback(mac, true);
  assert.equal(handed.tone, "info");
  assert.equal(handed.title, "Test notification handed to macOS");
  assert.match(handed.text, /does not tell MoviBox whether it showed it/);
  assert.match(handed.text, /System Settings › Notifications › MoviBox/);
  assert.doesNotMatch(`${handed.title} ${handed.text}`, /was shown|delivered|success/i);

  const refused = testFeedback(
    { ...mac, sent: false, problem: "macOS does not know this copy of MoviBox." },
    true,
  );
  assert.equal(refused.tone, "error");
  assert.equal(refused.title, "The test notification was not shown");
  assert.match(refused.text, /^macOS does not know this copy of MoviBox\. You can allow/);

  const silent = testFeedback({ ...mac, sent: false, problem: null }, true);
  assert.match(silent.text, /^The system refused it\./);

  const desktop = testFeedback(
    {
      system: "your desktop",
      where: "your desktop's notification settings",
      canOpen: false,
      confirms: true,
      sent: true,
      problem: null,
    },
    true,
  );
  assert.equal(desktop.tone, "success");
  assert.equal(desktop.title, "Test notification sent");
});

test("a test says so when notifications are turned off in MoviBox", () => {
  assert.match(testFeedback(mac, false).text, /Notifications are turned off above/);
  assert.doesNotMatch(testFeedback(mac, true).text, /turned off above/);
  assert.doesNotMatch(
    testFeedback({ ...mac, sent: false }, false).text,
    /turned off above/,
    "a refusal is about the system, not the switch",
  );
});

// Settings once showed switches as on that the desktop app read as off. Both sides keep their own
// table of defaults, so this fails as soon as they drift apart again.
test("the switches start the same in Settings and in the desktop app", () => {
  const source = readFileSync(
    new URL("../src-tauri/src/moviebox/notifications/switches.rs", import.meta.url),
    "utf8",
  );
  const table = source.slice(source.indexOf("const SWITCHES"), source.indexOf("];"));
  const native = Object.fromEntries(
    [...table.matchAll(/\("(\w+)", (true|false)\)/g)].map(([, key, value]) => [
      key,
      value === "true",
    ]),
  );
  assert.deepEqual(native, {
    notifications: true,
    notifyComplete: true,
    notifyError: true,
    notifyMatch: false,
    notifyStale: true,
    notifyTitles: true,
    notifySound: false,
  });
  const shown = defaultPreferences as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(native))
    assert.equal(shown[key], value, `${key} starts the same on both sides`);
  assert.equal(defaultPreferences.quietHours, "Off");
  assert.match(source, /preferences\["quietHours"\] = json!\("Off"\)/);
});
