/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";

import { keptIn, placeLabel } from "../src/moviebox/phone-labels.ts";

const shared = "/storage/emulated/0/Movies/MoviBox";
const own = "/storage/emulated/0/Android/data/app.movibox/files/Download/MoviBox";

test("a video downloaded before the folder changed is still in the earlier folder", () => {
  const paths = [`${shared}/Movies/Film (2024)/Film.mkv`, `${own}/Series/Show/Season 01/e1.mkv`];
  assert.equal(keptIn(paths, own), true);
});

test("videos in the shared folder, or on another device, are not in MoviBox's own storage", () => {
  assert.equal(keptIn([`${shared}/Movies/Film (2024)/Film.mkv`], own), false);
  assert.equal(keptIn(["/Users/someone/Movies/Film.mkv"], own), false);
  assert.equal(keptIn([], own), false);
});

test("a folder that only starts with the same letters is another folder", () => {
  assert.equal(keptIn([`${own} old/Film.mkv`], own), false);
});

test("the summary names the shared folder only once Android allows it", () => {
  assert.equal(placeLabel(undefined), "MoviBox’s own storage on this phone");
  assert.equal(
    placeLabel({ shared: false, offered: true, folder: own, own }),
    "MoviBox’s own storage on this phone",
  );
  assert.equal(
    placeLabel({ shared: true, offered: true, folder: shared, own }),
    "Movies › MoviBox on this phone",
  );
});
