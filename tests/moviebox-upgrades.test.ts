/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoState, defaultPreferences, mediaById } from "../src/moviebox/model.ts";
import { ruleState, ruleSummary } from "../src/moviebox/monitoring-rules.ts";
import { newRule } from "../src/moviebox/rule-defaults.ts";
import {
  canUpgrade,
  demoUpgradeCheck,
  offeredTarget,
  qualityHeight,
  retarget,
  statedPicture,
  targetLabel,
  targetsAbove,
  upgradeLabel,
} from "../src/moviebox/upgrades.ts";
import type { Rule } from "../src/moviebox/types.ts";

const file = (quality: string, missing = false, path = "Movies/Film (2019).mkv") => ({
  quality,
  missing,
  path,
});
const base = newRule(mediaById("grand-budapest"), defaultPreferences);
const upgrade: Rule = { ...base, upgrade: true, scheduleMode: "scheduled" };

test("quality labels are read like the desktop scheduler reads them", () => {
  for (const [label, height] of [
    ["4K or better", 2160],
    ["2160p · English", 2160],
    ["1080p+", 1080],
    ["720p", 720],
    ["480p · Unknown audio", 480],
    ["Unknown quality", 0],
    ["Any quality", 0],
    ["", 0],
  ] as const)
    assert.equal(qualityHeight(label), height, label);
  assert.equal(targetLabel("4K or better"), "4K");
  assert.equal(targetLabel("1080p+"), "1080p");
  assert.equal(targetLabel("Any quality"), "Any quality");
});

test("only targets above the best movie file or the weakest episode are offered", () => {
  assert.deepEqual(targetsAbove([file("1080p · English")], "movie"), ["4K or better"]);
  assert.deepEqual(targetsAbove([file("480p")], "movie"), [
    "4K or better",
    "1080p or better",
    "720p or better",
  ]);
  assert.deepEqual(targetsAbove([file("720p"), file("4K")], "movie"), []);
  assert.deepEqual(targetsAbove([file("1080p"), file("4K")], "series"), ["4K or better"]);
  for (const files of [[], [file("Unknown quality")], [file("1080p", true)], [file("4K")]])
    assert.deepEqual(targetsAbove(files, "movie"), []);
  // A relinked file can be better than its label.
  assert.deepEqual(targetsAbove([file("1080p", false, "C:\\Movies\\Film.2160p.mkv")], "movie"), []);
});

test("the library offers the preferred quality and nothing the user did not ask for", () => {
  assert.equal(offeredTarget([file("1080p")], "movie", "4K or better"), "4K or better");
  assert.equal(offeredTarget([file("720p")], "movie", "1080p or better"), "1080p or better");
  assert.equal(offeredTarget([file("1080p")], "movie", "1080p or better"), undefined);
  assert.equal(offeredTarget([file("720p")], "movie", "Any quality"), undefined);
});

test("the suggested name follows the kind and target until the user changes it", () => {
  const { title } = mediaById("grand-budapest");
  const rule = retarget(base, title, { upgrade: true, quality: "4K or better" });
  assert.equal(rule.name, `${title} · 4K upgrade`);
  assert.equal(
    retarget(rule, title, { quality: "1080p or better" }).name,
    `${title} · 1080p upgrade`,
  );
  assert.equal(retarget(rule, title, { upgrade: false }).name, `${title} · 4K or better`);
  assert.equal(retarget({ ...rule, name: "Mine" }, title, { upgrade: false }).name, "Mine");
});

test("rules say that they upgrade and when they found something", () => {
  assert.equal(ruleSummary(upgrade), "Quality upgrade · to 4K");
  assert.equal(upgradeLabel(upgrade), "4K upgrade");
  assert.equal(ruleSummary(base), "First release · 4K or better");
  const found = { ...upgrade, upgradeFound: true };
  assert.equal(ruleState(upgrade, false).label, "Watching");
  assert.equal(ruleState(found, false).label, "Upgrade found");
  assert.equal(ruleState({ ...found, scheduleMode: "manual" }, false).label, "Upgrade found");
  assert.equal(ruleState(found, true).label, "Checking now");
  assert.equal(ruleState({ ...found, status: "error" }, false).label, "Action needed");
  assert.equal(ruleState({ ...found, status: "paused" }, false).label, "Paused");
  assert.equal(ruleState({ ...found, status: "complete" }, false).label, "Up to date");
  // A leftover flag means nothing once the rule is for new releases again.
  assert.equal(ruleState({ ...found, upgrade: false }, false).label, "Watching");
});

test("a preview check reports an upgrade without pretending to download it", () => {
  const found = demoUpgradeCheck(upgrade, [file("1080p")], "movie");
  assert.equal(found.upgradeFound, true);
  assert.match(found.result!, /preview only/);
  const done = demoUpgradeCheck(upgrade, [file("4K")], "movie");
  assert.deepEqual(done, {
    status: "complete",
    upgradeFound: false,
    result: "Nothing left to upgrade",
  });
  assert.equal(demoUpgradeCheck(upgrade, [file("4K")], "series").status, "active");
  assert.equal(demoUpgradeCheck(upgrade, [], "movie").status, "active");
});

test("the preview starts with one upgrade rule for a file that can be better", () => {
  const state = createDemoState();
  const rules = state.rules.filter((rule) => rule.upgrade);
  assert.equal(rules.length, 1);
  const files = state.library.filter((entry) => entry.mediaId === rules[0]!.mediaId);
  assert.ok(targetsAbove(files, "movie").includes(rules[0]!.quality));
  // The sidebar lists the first four rules.
  assert.ok(state.rules.indexOf(rules[0]!) < 4);
  assert.ok(state.library.some((entry) => entry.olderFiles?.length));
});

test("a picture format makes a file at the same resolution worth upgrading", () => {
  const plain = file("4K · WEB-DL · English");
  const vision = file("4K", false, "Movies/Film.2019.2160p.DV.HDR10.mkv");
  assert.deepEqual(targetsAbove([plain], "movie"), []);
  assert.deepEqual(targetsAbove([plain], "movie", "hdr"), ["4K or better"]);
  assert.deepEqual(targetsAbove([plain], "movie", "dv"), ["4K or better"]);
  assert.deepEqual(targetsAbove([file("4K · HDR10")], "movie", "hdr"), []);
  assert.deepEqual(targetsAbove([file("4K · HDR10")], "movie", "dv"), ["4K or better"]);
  assert.deepEqual(targetsAbove([vision], "movie", "dv"), []);
  // Never a lower resolution than the file has.
  assert.deepEqual(targetsAbove([file("1080p")], "movie", "dv"), [
    "4K or better",
    "1080p or better",
  ]);
  assert.deepEqual(targetsAbove([file("4K · Dolby Vision"), file("1080p")], "series", "dv"), [
    "4K or better",
    "1080p or better",
  ]);
  for (const [label, level] of [
    ["4K · WEB-DL · Dolby Vision · English", 2],
    ["Film.2160p.DoVi.mkv", 2],
    ["4K · HDR10+", 1],
    ["Film.2160p.HLG.mkv", 1],
    ["4K · WEB-DL · English", 0],
    ["Film.HDRip.mkv", 0],
  ] as const)
    assert.equal(statedPicture(label), level, label);
  assert.equal(canUpgrade([plain], "movie"), true);
  assert.equal(canUpgrade([vision], "movie"), false);
  const { title } = mediaById("grand-budapest");
  const rule = retarget(base, title, { upgrade: true, quality: "4K or better" });
  const asked = retarget(rule, title, { upgradePicture: "dv" });
  assert.equal(asked.name, `${title} · 4K Dolby Vision upgrade`);
  assert.equal(upgradeLabel(asked), "4K Dolby Vision upgrade");
  assert.equal(ruleSummary(asked), "Quality upgrade · to 4K Dolby Vision");
  assert.equal(demoUpgradeCheck(asked, [plain], "movie").upgradeFound, true);
  assert.equal(demoUpgradeCheck(rule, [plain], "movie").upgradeFound, false);
});
