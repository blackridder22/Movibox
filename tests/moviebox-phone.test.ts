/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { demoSourceReport } from "../src/moviebox/demo-sources.ts";
import { createDemoState, defaultPreferences } from "../src/moviebox/model.ts";
import {
  badgeLabel,
  cachedCount,
  dockCounts,
  filterSources,
  phoneSource,
  readyLine,
  titleFacts,
} from "../src/moviebox/phone-labels.ts";
import { sourceViews } from "../src/moviebox/source-rows.ts";

const title = { id: "dune", title: "Dune: Part One", year: "2021" };
const rows = sourceViews(demoSourceReport(title, defaultPreferences).sources);
const find = (part: string) => rows.find((row) => row.releaseTitle.includes(part))!;
const line = { loading: false, connected: true, provider: "TorBox" };

test("the dock counts downloads under way and monitors that found something", () => {
  const state = createDemoState();
  assert.deepEqual(dockCounts(state.jobs, state.rules), { downloads: 3, monitoring: 2 });
  const paused = state.rules.map((rule) => ({ ...rule, status: "paused" as const }));
  assert.equal(dockCounts([], paused).monitoring, 0);
  assert.equal(badgeLabel(100), "99+");
});

test("the line under a title leaves out what is unknown and shortens long genres", () => {
  const media = { year: "2022–2025", genres: ["Science Fiction", "Adventure"], rating: 0 };
  assert.deepEqual(titleFacts(media, "", "TMDB"), ["2022", "Science Fiction"]);
  assert.deepEqual(
    titleFacts({ year: "2024", genres: ["Sci-fi", "Adventure"], rating: 8.4 }, "2h 47m", "IMDb"),
    ["2024", "2h 47m", "Sci-fi · Adventure", "IMDb 8.4"],
  );
});

test("the billboard says whether the chosen release starts at once", () => {
  assert.deepEqual(readyLine({ ...line, release: rows[0] }), {
    tone: "ok",
    text: "Cached on TorBox · 4K DV · 18.4 GB · instant",
  });
  assert.equal(readyLine({ ...line, release: find("REMUX") }).tone, "warning");
  assert.equal(readyLine({ ...line, loading: true }).tone, "idle");
  assert.equal(readyLine(line).text, "No source found yet");
  assert.match(readyLine({ ...line, connected: false, release: rows[0] }).text, /^Connect TorBox/);
});

test("a release fits two short lines, and says why it does not match", () => {
  const best = phoneSource(rows[0]!);
  assert.equal(best.title, "4K WEB-DL");
  assert.equal(best.detail, "Dolby Vision · English · Atmos");
  assert.equal(best.tag?.label, "Best match");
  assert.equal(phoneSource(find("REMUX")).tag?.label, "Not cached");
  const french = phoneSource(find("FRENCH"));
  assert.equal(french.detail, "Audio in another language");
  assert.equal(french.warns, true);
  assert.equal(phoneSource(find("HDCAM")).title, "Cinema recording");
});

test("the source filters keep only matching releases", () => {
  assert.equal(filterSources(rows, "All").length, rows.length);
  assert.ok(filterSources(rows, "4K").every((row) => row.height === 2160));
  assert.ok(filterSources(rows, "1080p").every((row) => row.height === 1080));
  assert.equal(filterSources(rows, "Cached").length, cachedCount(rows));
  assert.ok(cachedCount(rows) > 0 && cachedCount(rows) < rows.length);
});
