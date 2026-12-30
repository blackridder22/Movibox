import assert from "node:assert/strict";
import { test } from "node:test";

import { createTrail, placeOf } from "../src/moviebox/trail.ts";

test("an address names its page and detail, whatever its options", () => {
  assert.equal(placeOf("#/downloads/abc?filter=active"), "downloads/abc");
  assert.equal(placeOf("#/discover?tab=series"), "discover");
  assert.equal(placeOf(""), "discover");
});

test("the trail knows the page one step back", () => {
  const trail = createTrail("#/discover");
  assert.equal(trail.previous(), undefined);
  assert.equal(trail.add("#/discover/tt1"), 1);
  assert.equal(trail.previous(), "#/discover");
});

test("a new page drops what lay ahead, as the browser does", () => {
  const trail = createTrail("#/discover");
  trail.add("#/discover/tt1");
  trail.add("#/downloads");
  trail.move(1, "#/discover/tt1");
  assert.equal(trail.add("#/library"), 2);
  assert.equal(trail.previous(), "#/discover/tt1");
  trail.move(0, "#/discover");
  assert.equal(trail.place(), 0);
  assert.equal(trail.previous(), undefined);
});

test("swapping the address adds no step", () => {
  const trail = createTrail("#/discover");
  trail.add("#/discover/tt1");
  assert.equal(trail.swap("#/discover/tt2"), 1);
  assert.equal(trail.previous(), "#/discover");
});

test("a run that starts in the middle of the history does not invent the pages before it", () => {
  const trail = createTrail("#/library", 3);
  assert.equal(trail.place(), 3);
  assert.equal(trail.previous(), undefined);
  trail.move(2, "#/downloads");
  trail.move(3, "#/library");
  assert.equal(trail.previous(), "#/downloads");
});
