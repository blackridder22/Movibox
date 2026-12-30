/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { demoSourceHealth, demoSourceReport } from "../src/moviebox/demo-sources.ts";
import { defaultPreferences } from "../src/moviebox/model.ts";
import {
  defaultSource,
  describeSource,
  failureLine,
  fromOrigin,
  mergeReports,
  originCounts,
  originNotes,
  plainFailure,
  sortSources,
  sourceProblem,
  sourceViews,
  type Source,
  type SourceSearchReport,
} from "../src/moviebox/source-rows.ts";
import {
  addonLink,
  addonRole,
  downloadSources,
  hasDownloadSource,
  healthLine,
  previewAddons,
  sourceSetup,
  timeAgo,
} from "../src/moviebox/source-setup.ts";

const older = (fields: Partial<Source>): Source => ({
  id: "s",
  name: "1080p · Alpha add-on",
  quality: "1080p · English",
  size: 4.2,
  cached: false,
  availability: "Cache not checked",
  verification: "unverified",
  ...fields,
});
const newer = (fields: Partial<Source>): Source => ({
  ...older({}),
  origin: { id: "alpha", name: "Alpha add-on", kind: "addon" },
  releaseTitle: "Film.2024.2160p.WEB-DL.DV.HEVC-GRP",
  height: 2160,
  type: "WEB-DL",
  cinema: false,
  codec: "HEVC",
  hdr: "Dolby Vision",
  audioFormat: "Atmos",
  audio: "stated",
  audioLabel: "English",
  languages: ["English"],
  group: "GRP",
  seeders: 120,
  score: 50,
  direct: false,
  fits: true,
  ...fields,
});
const report = (fields: Partial<SourceSearchReport>): SourceSearchReport => ({
  requestId: "r",
  startedAt: 0,
  finishedAt: 0,
  state: "matches",
  summary: "",
  sources: [],
  providers: [],
  warnings: [],
  ...fields,
});

test("a row from the newer search reads quality, type, picture and codec first", () => {
  const view = describeSource(newer({ cached: true }));
  assert.equal(view.headline, "4K · WEB-DL · Dolby Vision · HEVC");
  assert.equal(view.audio, "English · Atmos");
  assert.equal(view.releaseTitle, "Film.2024.2160p.WEB-DL.DV.HEVC-GRP");
  assert.deepEqual(view.origin, { id: "alpha", name: "Alpha add-on", kind: "addon" });
  assert.equal(view.stateLabel, "Ready");
  assert.equal(view.seeders, 120);
  assert.equal(view.group, "GRP");
  assert.equal(view.fits, true);
  assert.equal(view.fitNote, "");
});

test("a row without the newer fields falls back to its name and quality text", () => {
  const addon = describeSource(older({}));
  assert.equal(addon.headline, "1080p");
  assert.equal(addon.audio, "English");
  assert.deepEqual(addon.origin, { id: "name:Alpha add-on", name: "Alpha add-on", kind: "addon" });
  assert.equal(addon.releaseTitle, "");
  assert.equal(addon.stateLabel, "Needs preparing");
  assert.equal(addon.seeders, null);
  assert.equal(addon.fits, true);

  const indexer = describeSource(
    older({
      name: "My indexer · Film.2024.1080p.BluRay.x264-GRP",
      releaseTitle: "Film.2024.1080p.BluRay.x264-GRP",
      quality: "0p · Unknown audio",
    }),
  );
  assert.deepEqual(indexer.origin, { id: "name:My indexer", name: "My indexer", kind: "indexer" });
  assert.equal(indexer.headline, "1080p", "the height is read from the release name");
  assert.equal(indexer.audio, "Language not stated");

  const bare = describeSource(older({ name: "Something", quality: "0p · Unknown audio" }));
  assert.equal(bare.headline, "Quality not stated");
  assert.equal(bare.origin.name, "Your sources");
  assert.equal(
    describeSource(older({ name: "4K · Alpha add-on", quality: "4K · French, English" })).audio,
    "French, English",
  );
});

test("readiness on the debrid account is told apart from a direct link and a blocked row", () => {
  assert.equal(describeSource(newer({ cached: true })).state, "ready");
  assert.equal(describeSource(newer({ cached: false })).state, "prepare");
  assert.equal(describeSource(newer({ cached: true, direct: true })).stateLabel, "Direct link");
  assert.equal(
    describeSource(older({ cached: true, availability: "Direct link found · file not verified" }))
      .state,
    "direct",
  );
  const blocked = describeSource(newer({ blocked: true, availability: "Connect TorBox" }));
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.stateLabel, "Can't download");
});

test("a cinema recording and a release that does not fit say so", () => {
  const cinema = describeSource(
    newer({ cinema: true, type: "Cinema recording", height: 0, hdr: undefined, codec: undefined }),
  );
  assert.equal(cinema.cinema, true);
  assert.equal(cinema.headline, "Quality not stated", "the row marks the recording with a tag");
  const off = describeSource(newer({ fits: false, fitNote: "Audio in another language" }));
  assert.equal(off.fits, false);
  assert.equal(off.fitNote, "Audio in another language");
  assert.equal(describeSource(newer({ fits: false })).fitNote, "Not what you asked for");
});

test("the list keeps the search's order, with fitting rows first and blocked rows last", () => {
  const rows = sourceViews([
    newer({ id: "blocked", blocked: true }),
    newer({ id: "off", fits: false, fitNote: "Lower quality than you asked for" }),
    newer({ id: "first" }),
    newer({ id: "second" }),
  ]);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["first", "second", "off", "blocked"],
  );
  assert.deepEqual(
    rows.map((row) => row.best),
    [true, false, false, false],
  );
  assert.equal(defaultSource(rows)?.id, "first");

  const none = sourceViews([newer({ id: "off", fits: false }), newer({ id: "b", blocked: true })]);
  assert.equal(
    none.some((row) => row.best),
    false,
    "nothing is called the best match when nothing fits",
  );
  assert.equal(defaultSource(none)?.id, "off");
  assert.equal(defaultSource([]), undefined);
});

test("sorting by size or seeders leaves rows without the figure at the end", () => {
  const rows = sourceViews([
    newer({ id: "a", size: 8, seeders: 5 }),
    newer({ id: "b", size: null, seeders: null }),
    newer({ id: "c", size: 20, seeders: 900 }),
    newer({ id: "d", size: 2, seeders: 40 }),
  ]);
  const ids = (sort: Parameters<typeof sortSources>[1]) =>
    sortSources(rows, sort).map((row) => row.id);
  assert.deepEqual(ids("Best match"), ["a", "b", "c", "d"]);
  assert.deepEqual(ids("Largest"), ["c", "a", "d", "b"]);
  assert.deepEqual(ids("Smallest"), ["d", "a", "c", "b"]);
  assert.deepEqual(ids("Most seeders"), ["c", "d", "a", "b"]);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["a", "b", "c", "d"],
    "the rows passed in are not reordered",
  );
});

test("results are counted per origin and can be narrowed to one", () => {
  const beta = { id: "beta", name: "Beta indexer", kind: "indexer" as const };
  const rows = sourceViews([
    newer({ id: "1", cached: true }),
    newer({ id: "2", origin: beta }),
    newer({ id: "3" }),
    older({ id: "4", name: "720p · Older add-on" }),
  ]);
  assert.deepEqual(
    originCounts(rows).map((origin) => [origin.name, origin.kind, origin.count, origin.ready]),
    [
      ["Alpha add-on", "addon", 2, 1],
      ["Beta indexer", "indexer", 1, 0],
      ["Older add-on", "addon", 1, 0],
    ],
  );
  assert.deepEqual(
    fromOrigin(rows, "beta").map((row) => row.id),
    ["2"],
  );
  assert.equal(fromOrigin(rows, "").length, 4);
});

test("an empty search says why, in plain words, with the next step", () => {
  assert.equal(sourceProblem(report({ sources: [newer({})] }), ""), undefined);
  assert.equal(sourceProblem(undefined, ""), undefined);
  const none = sourceProblem(report({ state: "missing_provider" }), "")!;
  assert.equal(none.kind, "no-source");
  assert.equal(none.title, "No source set up");
  assert.equal(
    none.text,
    "MoviBox searches the add-ons and indexers you add. Add one in Settings.",
  );
  const failed = sourceProblem(
    report({
      state: "error",
      providers: [
        {
          name: "Alpha add-on",
          status: "failed",
          received: 0,
          accepted: 0,
          rejected: {},
          message: "Service timed out",
        },
      ],
    }),
    "",
  )!;
  assert.equal(failed.kind, "failed");
  assert.match(failed.text, /^Alpha add-on could not be searched: it took too long to answer\./);
  const empty = sourceProblem(report({ state: "empty" }), "")!;
  assert.equal(empty.kind, "empty");
  assert.match(empty.text, /^None of your sources has a release/);
  const aside = sourceProblem(
    report({
      state: "empty",
      providers: [
        {
          name: "Alpha add-on",
          status: "searched",
          received: 3,
          accepted: 0,
          rejected: { "a different title": 3 },
          message: "",
        },
      ],
    }),
    "",
  )!;
  assert.match(aside.text, /^Your sources sent 3 results, but none could be used\./);
  assert.equal(sourceProblem(undefined, "Search canceled")!.title, "Search canceled");
  assert.equal(sourceProblem(undefined, "Open the title first")!.text, "Open the title first");
});

test("failures and rejections are worded without codes or developer terms", () => {
  assert.equal(plainFailure("Manifest request timed out"), "it took too long to answer");
  assert.equal(plainFailure("Service returned HTTP 503"), "it is having problems right now");
  assert.match(plainFailure("Service returned HTTP 403"), /^it refused the request/);
  assert.match(plainFailure("Service returned HTTP 429"), /slow down/);
  assert.equal(plainFailure("Service could not be reached"), "it could not be reached");
  assert.equal(
    plainFailure("Add-on returned no valid streams array"),
    "it sent an answer MoviBox could not read",
  );
  assert.equal(plainFailure(""), "it did not answer");
  for (const text of ["HTTP 500", "HTTP 404", "HTTP 418"].map((code) => `Service returned ${code}`))
    assert.doesNotMatch(plainFailure(text), /\d{3}|HTTP/);

  const notes = originNotes(
    report({
      providers: [
        {
          id: "alpha",
          kind: "addon",
          ms: 1240,
          name: "Alpha add-on",
          status: "searched",
          received: 34,
          accepted: 12,
          rejected: { "quality below preference": 9, "looks fake or mislabeled": 13, none: 0 },
          message: "34 returned · 12 passed source filters",
        },
        {
          name: "Titles add-on",
          status: "skipped",
          received: 0,
          accepted: 0,
          rejected: {},
          message: "Metadata/catalog only for this title; no download-source request was sent.",
        },
        {
          id: "beta",
          kind: "indexer",
          ms: 20000,
          name: "Beta indexer",
          status: "failed",
          received: 0,
          accepted: 0,
          rejected: {},
          message: "Service timed out",
        },
      ],
    }),
  );
  assert.deepEqual(notes[0], {
    key: "alpha",
    name: "Alpha add-on",
    kind: "Add-on",
    tone: "ok",
    line: "34 results, 12 usable · 1.2 s",
    setAside: [
      "13 set aside: looks fake or mislabeled",
      "9 set aside: lower quality than you asked for",
    ],
  });
  assert.equal(notes[1]!.line, "Not searched: it does not offer downloads for this title.");
  assert.equal(notes[1]!.tone, "idle");
  assert.equal(notes[2]!.line, "Could not be searched: it took too long to answer.");
  assert.equal(notes[2]!.kind, "Indexer");
});

test("the searches of one season read as one", () => {
  const provider = (
    status: "searched" | "skipped" | "failed",
    received: number,
    accepted: number,
    rejected: Record<string, number> = {},
  ) => ({ id: "alpha", name: "Alpha add-on", status, received, accepted, rejected, message: "" });
  const merged = mergeReports([
    report({ state: "missing_provider", providers: [provider("skipped", 0, 0)] }),
    report({
      state: "matches",
      sources: [newer({ id: "1" })],
      providers: [provider("searched", 10, 1, { "a different episode": 9 })],
      warnings: ["w"],
    }),
    report({
      state: "empty",
      sources: [newer({ id: "2" })],
      providers: [provider("searched", 4, 1, { "a different episode": 3 })],
      warnings: ["w"],
    }),
  ])!;
  assert.equal(merged.state, "matches");
  assert.equal(merged.sources.length, 2);
  assert.deepEqual(merged.warnings, ["w"]);
  assert.equal(merged.providers.length, 1);
  assert.deepEqual(
    [merged.providers[0]!.status, merged.providers[0]!.received, merged.providers[0]!.accepted],
    ["searched", 14, 2],
  );
  assert.deepEqual(merged.providers[0]!.rejected, { "a different episode": 12 });
  assert.equal(
    mergeReports([report({ state: "missing_provider" }), report({ state: "missing_provider" })])!
      .state,
    "missing_provider",
  );
  assert.equal(mergeReports([]), undefined);
  assert.equal(failureLine(merged), "");
});

test("the preview's sources exercise every row state", () => {
  const title = { id: "film", title: "The Film: Part Two", year: "2024" };
  const demo = demoSourceReport(title, defaultPreferences);
  const rows = sourceViews(demo.sources);
  assert.equal(demo.state, "matches");
  assert.equal(originCounts(rows).length, 3, "several origins");
  assert.deepEqual([...new Set(originCounts(rows).map((origin) => origin.kind))].sort(), [
    "addon",
    "indexer",
    "public",
  ]);
  assert.equal(rows[0]!.best, true);
  assert.equal(rows[0]!.headline, "4K · WEB-DL · Dolby Vision · HEVC");
  assert.equal(rows[0]!.releaseTitle, "The.Film.Part.Two.2024.2160p.WEB-DL.DV.HEVC.Atmos-DEMO");
  assert.ok(rows.some((row) => row.cinema && row.fitNote === "Cinema recording"));
  assert.ok(rows.some((row) => row.fitNote === "Audio in another language"));
  assert.ok(rows.some((row) => row.fitNote === "Lower quality than you asked for"));
  assert.ok(rows.some((row) => row.fitNote === "Larger than your 40 GB limit"));
  assert.ok(rows.some((row) => row.state === "prepare"));
  assert.ok(rows.some((row) => row.state === "direct" && row.seeders === null));
  assert.ok(rows.some((row) => row.audio.startsWith("Language not stated")));
  assert.ok(rows.every((row) => !row.blocked));

  const any = sourceViews(
    demoSourceReport(title, {
      ...defaultPreferences,
      quality: "Any quality",
      language: "Any language",
      maxSize: "100",
    }).sources,
  );
  assert.ok(any.every((row) => row.fits));

  const episode = demoSourceReport(title, defaultPreferences, "normal", "S02E05");
  assert.match(episode.sources[0]!.releaseTitle!, /^The\.Film\.Part\.Two\.S02E05\./);

  const disconnected = sourceViews(
    demoSourceReport(title, defaultPreferences, "provider-error").sources,
  );
  assert.ok(disconnected.some((row) => row.blocked));
  assert.ok(
    disconnected.some((row) => row.state === "direct"),
    "a direct link needs no account",
  );

  assert.equal(
    sourceProblem(demoSourceReport(title, defaultPreferences, "offline"), "")!.kind,
    "failed",
  );
  assert.equal(
    sourceProblem(demoSourceReport(title, defaultPreferences, "no-source"), "")!.kind,
    "empty",
  );
  const catalogOnly = {
    ...defaultPreferences,
    addons: defaultPreferences.addons.filter((addon) => addon.id === "cinemeta"),
  };
  assert.equal(sourceProblem(demoSourceReport(title, catalogOnly), "")!.kind, "no-source");
});

test("one check decides whether a search has anywhere to look", () => {
  const titles = {
    id: "cinemeta",
    name: "Cinemeta",
    enabled: true,
    capabilities: ["catalog", "meta"],
  };
  const streams = {
    id: "a",
    name: "Alpha add-on",
    enabled: true,
    capabilities: ["stream", "meta"],
  };
  const fresh = { id: "b", name: "Fresh add-on", enabled: true };
  const indexer = { id: "i", name: "My indexer", enabled: true };
  assert.equal(hasDownloadSource({ addons: [titles] }), false, "a catalog is not a source");
  assert.equal(sourceSetup({ addons: [titles] }), "none");
  assert.equal(sourceSetup({ addons: [] }, []), "none");
  assert.equal(hasDownloadSource({ addons: [titles, streams] }), true);
  assert.equal(hasDownloadSource({ addons: [titles, { ...streams, enabled: false }] }), false);
  assert.equal(hasDownloadSource({ addons: [titles] }, [indexer]), true);
  assert.equal(hasDownloadSource({ addons: [titles] }, [{ ...indexer, enabled: false }]), false);
  assert.equal(sourceSetup({ addons: [titles, fresh] }), "unchecked");
  assert.equal(hasDownloadSource({ addons: [titles, fresh] }), false);
  assert.deepEqual(downloadSources({ addons: [titles, streams, fresh] }, [indexer]), [
    "Alpha add-on",
    "My indexer",
  ]);
  assert.deepEqual(addonRole(streams), {
    downloads: true,
    label: "Finds downloads · Titles and episode details",
  });
  assert.deepEqual(addonRole(titles), {
    downloads: false,
    label: "Titles and episode details · does not find downloads",
  });
  assert.equal(addonRole(fresh).downloads, undefined);
  assert.equal(hasDownloadSource({ addons: previewAddons(defaultPreferences.addons) }), true);
  assert.equal(
    hasDownloadSource({ addons: previewAddons(defaultPreferences.addons.slice(0, 1)) }),
    false,
  );
});

test("a source's last search reads as one line", () => {
  const now = 1_000_000_000;
  const health = {
    id: "a",
    name: "Alpha add-on",
    kind: "addon" as const,
    lastSearchAt: now - 2 * 60_000,
    lastOkAt: now - 2 * 60_000,
    lastError: null,
    received: 34,
    accepted: 12,
    failures: 0,
  };
  assert.deepEqual(healthLine(health, now), {
    tone: "ok",
    text: "Last search 2 min ago · 34 results, 12 usable",
  });
  assert.equal(
    healthLine({ ...health, received: 0, accepted: 0 }, now).text,
    "Last search 2 min ago · 0 results",
  );
  assert.deepEqual(healthLine({ ...health, failures: 3, lastError: "timed out." }, now), {
    tone: "failed",
    text: "Failed 3 times in a row: it took too long to answer",
  });
  assert.equal(
    healthLine({ ...health, failures: 1, lastError: null }, now).text,
    "Last search failed",
  );
  assert.equal(
    healthLine({ ...health, failures: 2, lastError: "HTTP 503" }, now).text,
    "Failed 2 times in a row: it is having problems right now",
  );
  assert.deepEqual(healthLine(undefined, now), { tone: "idle", text: "Not searched yet" });
  assert.equal(healthLine({ ...health, lastSearchAt: null }, now).text, "Not searched yet");
  assert.equal(timeAgo(now - 20_000, now), "just now");
  assert.equal(timeAgo(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(timeAgo(now - 26 * 3_600_000, now), "1 day ago");
  const demo = demoSourceHealth(defaultPreferences.addons, now);
  assert.deepEqual(
    demo.map((item) => item.id),
    ["demo-source"],
    "the catalog add-on is not a source",
  );
  assert.equal(healthLine(demo[0], now).tone, "ok");
});

test("an add-on link is checked the way the desktop app checks it", () => {
  assert.deepEqual(addonLink(" stremio://addon.example/key/manifest.json "), {
    url: "https://addon.example/key/manifest.json",
  });
  assert.deepEqual(addonLink("http://127.0.0.1:7000/manifest.json"), {
    url: "http://127.0.0.1:7000/manifest.json",
  });
  for (const wrong of ["", "addon.example", "ftp://addon.example/manifest.json"])
    assert.ok("error" in addonLink(wrong), wrong);
  assert.ok("error" in addonLink("https://user:pass@addon.example/manifest.json"));
  const incomplete = addonLink("https://addon.example/configure");
  assert.ok("error" in incomplete && incomplete.error.includes("manifest.json"));
});
