/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  demoRemove,
  demoSubtitleSearch,
  demoSubtitleTasks,
  demoUse,
} from "../src/moviebox/subtitle-demo.ts";
import {
  accountSummary,
  candidateFlags,
  languageCode,
  languageName,
  matchLabel,
  matchNote,
  nextCandidate,
  sourceSummary,
  startLanguages,
  subtitleSetup,
  toggleLanguage,
  type SubtitleCandidate,
  type SubtitleLanguageResult,
} from "../src/moviebox/subtitle-search.ts";
import { defaultPreferences } from "../src/moviebox/model.ts";
import { groupTasks } from "../src/moviebox/subtitle-tasks.ts";

const candidate = (id: string, extra: Partial<SubtitleCandidate> = {}): SubtitleCandidate => ({
  id,
  origin: { id: "opensubtitles", name: "OpenSubtitles", kind: "opensubtitles" },
  release: `Fixture.${id}`,
  language: "fr",
  match: "title",
  hearingImpaired: false,
  machineTranslated: false,
  forced: false,
  tried: false,
  current: false,
  ...extra,
});

const result = (candidates: SubtitleCandidate[]): SubtitleLanguageResult => ({
  language: "fr",
  name: "French",
  current: null,
  embedded: false,
  total: candidates.length,
  candidates,
});

test("languages are shown by name and searched by code, whichever way they arrive", () => {
  assert.equal(languageName("fr"), "French");
  assert.equal(languageName("FR"), "French");
  assert.equal(languageName("French"), "French");
  // A code MoviBox has no name for is still shown, never dropped.
  assert.equal(languageName("nl"), "NL");
  assert.equal(languageCode("Portuguese"), "pt");
  assert.equal(languageCode("pt"), "pt");
  assert.equal(languageCode("Klingon"), "");
});

test("the language picker starts on the user's language and holds one to four", () => {
  assert.deepEqual(startLanguages("French"), ["fr"]);
  assert.deepEqual(startLanguages(undefined), ["en"]);
  assert.deepEqual(startLanguages("something else"), ["en"]);
  assert.deepEqual(toggleLanguage(["fr"], "en"), ["fr", "en"]);
  assert.deepEqual(toggleLanguage(["fr", "en"], "fr"), ["en"]);
  // The last language cannot be taken away, and a fifth cannot be added.
  assert.deepEqual(toggleLanguage(["fr"], "fr"), ["fr"]);
  assert.deepEqual(toggleLanguage(["fr", "en", "es", "de"], "it"), ["fr", "en", "es", "de"]);
});

test("the match says how well a subtitle fits this exact file", () => {
  assert.equal(matchLabel("hash", true), "Same file");
  assert.equal(matchLabel("release", false), "Same release");
  assert.equal(matchLabel("title", true), "Same episode only");
  assert.equal(matchLabel("title", false), "Same movie only");
  assert.match(matchNote("title", true), /episode.*timed differently/);
  assert.match(matchNote("title", false), /movie/);
});

test("flags name what the user should know before choosing", () => {
  assert.deepEqual(candidateFlags(candidate("plain")), []);
  const labels = candidateFlags(
    candidate("all", {
      variant: "Brazilian",
      hearingImpaired: true,
      machineTranslated: true,
      forced: true,
      trusted: true,
      tried: true,
    }),
  ).map((flag) => flag.label);
  assert.deepEqual(labels, [
    "Brazilian",
    "Hearing impaired",
    "Machine translated",
    "Forced",
    "Trusted uploader",
    "Tried before",
  ]);
  const warned = candidateFlags(candidate("mt", { machineTranslated: true, forced: true }));
  assert.ok(warned.every((flag) => flag.tone === "warning"));
});

test("Try another takes the best subtitle that is neither in use nor already tried", () => {
  const list = result([
    candidate("a", { current: true }),
    candidate("b", { tried: true }),
    candidate("c"),
    candidate("d"),
  ]);
  assert.equal(nextCandidate(list)?.id, "c");
  assert.equal(
    nextCandidate(result([candidate("a", { current: true }), candidate("b", { tried: true })])),
    undefined,
  );
});

test("what can be asked is known from the settings before any search", () => {
  const nothing = subtitleSetup(defaultPreferences);
  assert.deepEqual(nothing, { account: false, addons: [], ready: false });
  const addons = [
    { id: "a", name: "First", url: "", enabled: true, capabilities: ["stream", "subtitles"] },
    { id: "b", name: "Off", url: "", enabled: false, capabilities: ["subtitles"] },
    { id: "c", name: "Streams", url: "", enabled: true, capabilities: ["stream"] },
  ];
  assert.deepEqual(subtitleSetup({ ...defaultPreferences, addons }).addons, ["First"]);
  assert.equal(subtitleSetup({ ...defaultPreferences, addons }).ready, true);
  // Turning add-ons off for subtitles leaves nothing to ask.
  assert.equal(
    subtitleSetup({ ...defaultPreferences, addons, subtitleAddons: false }).ready,
    false,
  );
  assert.equal(
    subtitleSetup({ ...defaultPreferences, subtitlesAccount: { connected: true } }).ready,
    true,
  );
});

test("each source reports for itself, so one failing does not hide the others", () => {
  const source = { id: "x", name: "Fixture add-on", kind: "addon" as const, found: 0 };
  assert.equal(sourceSummary({ ...source, state: "ok", found: 3 }), "Fixture add-on · 3 subtitles");
  assert.equal(sourceSummary({ ...source, state: "ok", found: 1 }), "Fixture add-on · 1 subtitle");
  assert.equal(
    sourceSummary({ ...source, state: "empty" }),
    "Fixture add-on · nothing for this video",
  );
  assert.equal(
    sourceSummary({ ...source, state: "failed", message: "It did not answer" }),
    "Fixture add-on · could not be reached: It did not answer",
  );
  assert.equal(
    sourceSummary({ ...source, state: "failed" }),
    "Fixture add-on · could not be reached",
  );
  assert.equal(
    sourceSummary({ ...source, state: "skipped", message: "daily limit reached" }),
    "Fixture add-on · not asked: daily limit reached",
  );
});

test("Settings shows the account as it really is", () => {
  assert.equal(accountSummary(undefined).label, "Not connected");
  assert.equal(accountSummary({ state: "disconnected" }).action, "connect");
  const expired = accountSummary({ state: "expired" });
  assert.equal(expired.label, "Session expired");
  assert.equal(expired.tone, "warning");
  assert.equal(expired.action, "reconnect");
  const refused = accountSummary({ state: "wrong_password" });
  assert.equal(refused.label, "Password refused");
  assert.equal(refused.tone, "error");
  const limit = accountSummary({ state: "limit" }, "Dec 28, 09:00");
  assert.equal(limit.label, "Daily limit reached");
  assert.match(limit.detail, /until Dec 28, 09:00/);
  assert.match(limit.detail, /add-ons are not affected/);
  assert.match(accountSummary({ state: "limit" }).detail, /for now/);
  assert.equal(accountSummary({ state: "refused" }).label, "API key refused");
  assert.equal(accountSummary({ state: "unreadable" }).tone, "error");
  assert.match(
    accountSummary({ state: "key_only", remaining: 3 }).detail,
    /3 downloads left today/,
  );
  const connected = accountSummary({
    state: "connected",
    renews: true,
    remaining: 17,
    allowed: 20,
  });
  assert.equal(connected.label, "Connected");
  assert.equal(connected.tone, "success");
  assert.match(connected.detail, /signs in again by itself/);
  assert.match(connected.detail, /17 of 20 downloads left today/);
  assert.doesNotMatch(accountSummary({ state: "connected" }).detail, /by itself/);
});

test("the preview has one sample of every kind of task and candidate", () => {
  const groups = groupTasks(demoSubtitleTasks(1_000_000));
  assert.ok(groups.attention.length && groups.looking.length && groups.missing.length);
  assert.ok(groups.done.length);
  const search = demoSubtitleSearch("Past Lives", ["en", "fr"]);
  assert.equal(search.video.file, "Past.Lives.1080p.WEB-DL.DDP5.1.H.264-DEMO.mkv");
  assert.deepEqual(
    search.languages.map((language) => language.name),
    ["English", "French"],
  );
  const english = search.languages[0]!;
  assert.equal(english.current?.file, "Past.Lives.1080p.WEB-DL.DDP5.1.H.264-DEMO.en.srt");
  assert.equal(search.languages[1]!.current, null);
  const matches = new Set(english.candidates.map((item) => item.match));
  assert.deepEqual([...matches].sort(), ["hash", "release", "title"]);
  assert.ok(english.candidates.some((item) => item.machineTranslated));
  assert.ok(english.candidates.some((item) => item.hearingImpaired));
  assert.ok(english.candidates.some((item) => item.forced));
  assert.ok(english.candidates.some((item) => item.origin.kind === "addon"));
});

test("choosing and removing in the preview change only the list on screen", () => {
  const search = demoSubtitleSearch("Past Lives", ["en"]);
  const first = search.languages[0]!.candidates[0]!;
  const second = nextCandidate(search.languages[0]!)!;
  const replaced = demoUse(search, "en", second.id).languages[0]!;
  assert.equal(replaced.candidates.find((item) => item.current)?.id, second.id);
  assert.equal(replaced.current?.release, second.release);
  // The one that was replaced is remembered as tried, so Try another moves on.
  assert.equal(replaced.candidates.find((item) => item.id === first.id)?.tried, true);
  assert.notEqual(nextCandidate(replaced)?.id, first.id);
  const removed = demoRemove(search, "en").languages[0]!;
  assert.equal(removed.current, null);
  assert.ok(removed.candidates.every((item) => !item.current));
  // The search passed in is left as it was.
  assert.equal(search.languages[0]!.candidates[0]!.current, true);
});
