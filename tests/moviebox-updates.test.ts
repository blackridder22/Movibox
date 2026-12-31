/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  updateNotice,
  updateOff,
  updateOffered,
  updateProgress,
  updateTakesOver,
  updateWorking,
} from "../src/moviebox/update-status.ts";

test("only an install MoviBox started itself holds the window", () => {
  const downloading = { state: "downloading", message: "", version: "1.0.1" };
  assert.equal(updateTakesOver({ ...downloading, automatic: true }), true);
  assert.equal(updateTakesOver({ ...downloading, state: "installing", automatic: true }), true);
  assert.equal(updateTakesOver({ ...downloading, automatic: false }), false);
  assert.equal(updateTakesOver(downloading), false);
  assert.equal(updateTakesOver({ state: "error", message: "", automatic: true }), false);
});

test("progress is a whole percentage, and unknown until the size is known", () => {
  assert.equal(updateProgress({ state: "downloading", message: "", received: 0 }), null);
  assert.equal(updateProgress({ state: "downloading", message: "", received: 1, total: 3 }), 33);
  assert.equal(updateProgress({ state: "downloading", message: "", received: 9, total: 3 }), 100);
});

test("a version found in the background is announced, one about to install is not", () => {
  const found = { state: "available", message: "", version: "1.0.1", background: true };
  assert.equal(
    updateNotice({ ...found, step: "announce" }),
    "MoviBox 1.0.1 is available. It installs the next time MoviBox starts.",
  );
  assert.equal(updateNotice({ ...found, step: "offer" }), "MoviBox 1.0.1 is available.");
  assert.equal(updateNotice({ ...found, step: "install" }), null);
  // A check the person asked for answers on the Updates page.
  assert.equal(updateNotice({ ...found, background: false, step: "offer" }), null);
});

test("a phone speaks up about a fetched update only when it needs the person", () => {
  const ready = { state: "ready", message: "", version: "1.0.1", background: true };
  assert.equal(updateNotice({ ...ready, step: "offer" }), "MoviBox 1.0.1 is ready to install.");
  // Android installs this one by itself once the phone is not in use.
  assert.equal(updateNotice({ ...ready, step: "install" }), null);
  assert.equal(updateNotice({ ...ready, background: false, step: "offer" }), null);
  assert.equal(updateOffered(ready), true);
  assert.equal(updateOffered({ state: "available", message: "" }), true);
  assert.equal(updateOffered({ state: "downloading", message: "" }), false);
});

test("a failed install is only mentioned when MoviBox started it", () => {
  const failed = { state: "error", message: "Nothing was installed." };
  assert.equal(
    updateNotice({ ...failed, automatic: true }),
    "MoviBox could not update itself. Nothing was installed.",
  );
  assert.equal(updateNotice(failed), null);
  assert.equal(updateNotice({ state: "current", message: "MoviBox is up to date." }), null);
});

test("working and switched-off states are told apart", () => {
  for (const state of ["checking", "downloading", "installing"])
    assert.equal(updateWorking({ state, message: "" }), true);
  assert.equal(updateWorking({ state: "available", message: "" }), false);
  assert.equal(updateOff({ state: "unconfigured", message: "" }), true);
  assert.equal(updateOff({ state: "unsupported", message: "" }), true);
  assert.equal(updateOff({ state: "idle", message: "" }), false);
});
