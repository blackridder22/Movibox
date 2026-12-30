/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { plainFailure } from "../src/moviebox/source-rows.ts";
import { linkNote } from "../src/moviebox/source-setup.ts";

test("settings say where an add-on link with a key in it is kept", () => {
  assert.deepEqual(linkNote(), { place: "", hint: "" });
  assert.deepEqual(linkNote("something else"), { place: "", hint: "" });
  const kept = linkNote("kept");
  assert.equal(kept.place, "link kept in the system keychain");
  assert.equal(kept.problem, undefined);
  const settings = linkNote("settings");
  assert.equal(settings.place, "link kept in MoviBox settings");
  assert.match(settings.hint, /did not accept this link/);
  assert.equal(settings.problem, undefined);
});

test("an add-on whose link cannot be read says how to repair it", () => {
  const missing = linkNote("missing");
  assert.equal(missing.place, "link not readable");
  assert.match(missing.problem ?? "", /Choose Replace link and paste it again\.$/);
  // The same failure reads in plain words where a search reports it.
  assert.equal(
    plainFailure(
      "This add-on's link could not be read from the system keychain. Paste its link again in Settings → Sources & add-ons.",
    ),
    "its link could not be read from the system keychain. Paste its link again in Settings",
  );
});
