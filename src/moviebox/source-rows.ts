import { listedAgo } from "./deadeye.ts";

/**
 * Where a result came from: one of the user's add-ons, one of their indexers, the public search,
 * or their own debrid library.
 */
export type SourceOrigin = {
  id: string;
  name: string;
  kind: "addon" | "indexer" | "public" | "library";
};

/**
 * One result of a source search. The fields after `file` arrive with the newer search; a result
 * without them still carries everything it knows inside `name` and `quality`.
 */
export type Source = {
  id: string;
  name: string;
  quality: string;
  size: number | null;
  cached: boolean;
  availability: string;
  pack?: boolean;
  verification: "unverified" | "file_matched" | "mismatch";
  blocked?: boolean;
  file?: { name: string; size?: number };
  origin?: SourceOrigin;
  releaseTitle?: string;
  note?: string;
  height?: number;
  type?: string;
  cinema?: boolean;
  codec?: string;
  hdr?: string;
  audioFormat?: string;
  audio?: "stated" | "original" | "mixed" | "multi" | "unknown";
  audioLabel?: string;
  languages?: string[];
  group?: string;
  seeders?: number | null;
  score?: number;
  direct?: boolean;
  fits?: boolean;
  fitNote?: string;
  /** When its source listed it, for a release shown from an earlier search. */
  remembered?: number;
  /** The debrid account has not said yet whether it holds this release. */
  checking?: boolean;
};

export type SourceProviderReport = {
  id?: string;
  kind?: SourceOrigin["kind"];
  ms?: number;
  name: string;
  /** `searching` while a search runs and this source has not answered yet. */
  status: "skipped" | "searched" | "failed" | "searching";
  received: number;
  accepted: number;
  rejected: Record<string, number>;
  message: string;
  /** How many releases are shown from what it listed before, and when it listed them. */
  remembered?: number;
  rememberedAt?: number;
};

export type SourceSearchReport = {
  requestId: string;
  startedAt: number;
  finishedAt: number | null;
  /** `searching` only in the report of a search that is still running. */
  state: "missing_provider" | "error" | "empty" | "matches" | "searching";
  summary: string;
  sources: Source[];
  providers: SourceProviderReport[];
  warnings: string[];
  /** A search that is still running: who has not answered yet is in `pending`. */
  partial?: boolean;
  pending?: string[];
};

/** What a row shows, worked out once per result. */
export type SourceView = {
  id: string;
  origin: SourceOrigin;
  /** Quality and release type: "4K · WEB-DL · Dolby Vision · HEVC". */
  headline: string;
  /** The parts of the headline, each empty when the release does not say. */
  type: string;
  hdr: string;
  codec: string;
  /** Audio language and format: "English · Atmos". */
  audio: string;
  /** The release name as the origin wrote it; empty when it sent none. */
  releaseTitle: string;
  size: number | null;
  /** Where the release stands with the debrid account. `checking` until the account has said. */
  state: "ready" | "direct" | "prepare" | "blocked" | "checking";
  stateLabel: string;
  /** The provider's own words about the release, shown under the chosen one. */
  availability: string;
  seeders: number | null;
  group: string;
  cinema: boolean;
  pack: boolean;
  /** False when the release misses the quality, audio or size the search asked for. */
  fits: boolean;
  fitNote: string;
  blocked: boolean;
  cached: boolean;
  height: number;
  /** The first usable release that fits what was asked for. */
  best: boolean;
  /** Shown from an earlier search: "2 hours ago". Empty for a release listed just now. */
  listed: string;
};

export const sizeLabel = (size: number | null) => (size ? `${size.toFixed(1)} GB` : "Size unknown");

export const heightLabel = (height: number) =>
  height >= 2160 ? "4K" : height > 0 ? `${height}p` : "";

const heightIn = (text: string) =>
  /\b(4k|2160p)\b/i.test(text) ? 2160 : Number(/\b(\d{3,4})p\b/i.exec(text)?.[1] ?? 0);

const split = (text: string) =>
  text
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean);

// A result from before origins were sent names its origin inside `name`: an indexer writes
// "{indexer} · {release}", an add-on "{quality} · {add-on}".
function legacyOrigin(source: Source): SourceOrigin {
  const release = source.releaseTitle ?? "";
  const tail = ` · ${release}`;
  const name =
    release && source.name.endsWith(tail)
      ? source.name.slice(0, -tail.length)
      : split(source.name).slice(1).join(" · ");
  const shown = name.trim() || "Your sources";
  return { id: `name:${shown}`, name: shown, kind: release ? "indexer" : "addon" };
}

const unknownAudio = /^unknown audio$/i;

function headline(source: Source, height: number) {
  if (source.type === undefined && source.codec === undefined && source.hdr === undefined) {
    // "0p" and "Unknown quality" both mean the release did not say.
    const first = split(source.quality)[0] ?? "";
    return heightLabel(height) || (/^(0p|unknown quality)$/i.test(first) ? "" : first);
  }
  return [heightLabel(height), source.cinema ? "" : source.type, source.hdr, source.codec]
    .filter(Boolean)
    .join(" · ");
}

function audio(source: Source) {
  if (source.audioLabel !== undefined)
    return [source.audioLabel, source.audioFormat].filter(Boolean).join(" · ");
  const stated = split(source.quality)
    .slice(1)
    .filter((part) => !unknownAudio.test(part));
  return stated.join(" · ") || "Language not stated";
}

export function describeSource(source: Source): SourceView {
  const height = source.height ?? heightIn(`${source.quality} ${source.name}`);
  const blocked = !!source.blocked;
  const direct = source.direct ?? (source.cached && /^direct link/i.test(source.availability));
  const state = blocked
    ? "blocked"
    : direct
      ? "direct"
      : source.checking
        ? "checking"
        : source.cached
          ? "ready"
          : "prepare";
  return {
    id: source.id,
    origin: source.origin ?? legacyOrigin(source),
    headline: headline(source, height) || "Quality not stated",
    type: source.cinema ? "Cinema recording" : (source.type ?? ""),
    hdr: source.hdr ?? "",
    codec: source.codec ?? "",
    audio: audio(source),
    releaseTitle: (source.releaseTitle ?? "").trim(),
    size: source.size,
    state,
    stateLabel: {
      ready: "Ready",
      direct: "Direct link",
      prepare: "Needs preparing",
      blocked: "Can't download",
      checking: "Checking…",
    }[state],
    availability: source.availability,
    seeders: source.seeders ?? null,
    group: source.group ?? "",
    cinema: !!source.cinema,
    pack: !!source.pack,
    fits: source.fits !== false,
    fitNote: source.fits === false ? source.fitNote || "Not what you asked for" : "",
    blocked,
    cached: source.cached,
    height,
    best: false,
    listed: source.remembered ? listedAgo(source.remembered) : "",
  };
}

/**
 * Every result as a row, best match first: usable before blocked, fitting before not fitting,
 * and otherwise the order the search sent, which is already best first.
 */
export function sourceViews(sources: Source[]): SourceView[] {
  const rank = (view: SourceView) => Number(view.blocked) * 2 + Number(!view.fits);
  const rows = sources
    .map((source, index) => ({ view: describeSource(source), index }))
    .sort((a, b) => rank(a.view) - rank(b.view) || a.index - b.index)
    .map((row) => row.view);
  const best = rows[0];
  if (best && best.fits && !best.blocked) rows[0] = { ...best, best: true };
  return rows;
}

export const sourceSorts = ["Best match", "Largest", "Smallest", "Most seeders"] as const;
export type SourceSort = (typeof sourceSorts)[number];

/** `rows` in the chosen order. Rows without the figure being sorted on keep their place at the end. */
export function sortSources(rows: SourceView[], sort: SourceSort): SourceView[] {
  if (sort === "Best match") return rows;
  const figure = (row: SourceView) => (sort === "Most seeders" ? row.seeders : row.size);
  const direction = sort === "Smallest" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const x = figure(a.row);
      const y = figure(b.row);
      if (x === null || y === null)
        return Number(x === null) - Number(y === null) || a.index - b.index;
      return (x - y) * direction || a.index - b.index;
    })
    .map((item) => item.row);
}

export type OriginCount = SourceOrigin & { count: number; ready: number };

/** The origins that returned something, in the order their best result appears. */
export function originCounts(rows: SourceView[]): OriginCount[] {
  const origins = new Map<string, OriginCount>();
  for (const row of rows) {
    const entry = origins.get(row.origin.id) ?? { ...row.origin, count: 0, ready: 0 };
    entry.count += 1;
    if (row.state === "ready" || row.state === "direct") entry.ready += 1;
    origins.set(row.origin.id, entry);
  }
  return [...origins.values()];
}

export const fromOrigin = (rows: SourceView[], origin: string) =>
  origin ? rows.filter((row) => row.origin.id === origin) : rows;

/** The release picked when the user has not chosen one: the best usable row. */
export const defaultSource = (rows: SourceView[]) => rows.find((row) => !row.blocked) ?? rows[0];

export const originKind = (kind: SourceOrigin["kind"]) =>
  ({
    addon: "Add-on",
    indexer: "Indexer",
    public: "Public search",
    library: "Already in your debrid account",
  })[kind];

/** What stands in for a source that did not answer: "Showing the 3 releases it listed 2 hours ago." */
const standIn = (provider: SourceProviderReport) =>
  provider.remembered && provider.rememberedAt
    ? `Showing the ${plural(provider.remembered, "release")} it listed ${listedAgo(provider.rememberedAt)}.`
    : "";

const plural = (count: number, word: string) =>
  `${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;

// Reasons written before the search described them in plain words.
const olderReasons: Record<string, string> = {
  "suspicious source": "looks fake or mislabeled",
  "quality below preference": "lower quality than you asked for",
  "audio language not identified": "audio in another language, or none stated",
  "requested audio language not advertised": "audio in another language, or none stated",
  "size exceeds limit": "larger than your size limit",
  "different season": "a different season",
  "different episode": "a different episode",
  "unsupported download format": "a kind of link MoviBox cannot download",
  "invalid source metadata": "could not be read",
  "above search limit": "beyond the first 200 results",
  "identity not verified": "could not be matched to this title",
};
export const plainReason = (reason: string) => olderReasons[reason] ?? reason;

/** Why an origin could not be searched, without status codes or addresses. */
export function plainFailure(message: string) {
  const code = Number(/\bHTTP (\d{3})\b/i.exec(message)?.[1] ?? 0);
  if (/keychain/i.test(message))
    return "its link could not be read from the system keychain. Paste its link again in Settings";
  if (/timed? ?out/i.test(message)) return "it took too long to answer";
  if (code === 429) return "it asked MoviBox to slow down. Try again in a few minutes";
  if (code === 401 || code === 403)
    return "it refused the request. Check its link or key in Settings";
  if (code === 404) return "it has nothing at its address. Check its link in Settings";
  if (code >= 500) return "it is having problems right now";
  if (code) return "it answered with an error";
  if (/could not be reached|unreachable|connect|network|dns/i.test(message))
    return "it could not be reached";
  if (/invalid json|no valid|invalid|parse/i.test(message))
    return "it sent an answer MoviBox could not read";
  return message.trim().replace(/\.$/, "") || "it did not answer";
}

export type OriginNote = {
  key: string;
  name: string;
  kind: string;
  tone: "ok" | "idle" | "failed";
  /** What happened, in one line. */
  line: string;
  /** Results it sent that are not in the list, with the reason. */
  setAside: string[];
};

const seconds = (ms?: number) =>
  ms === undefined
    ? ""
    : ms < 950
      ? "under a second"
      : `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s`;

/** What each origin did in a search: for the "Why so few results?" notes. */
export function originNotes(report: SourceSearchReport): OriginNote[] {
  return report.providers.map((provider, index) => {
    const took = seconds(provider.ms);
    const line =
      provider.status === "failed"
        ? [`Could not be searched: ${plainFailure(provider.message)}.`, standIn(provider)]
            .filter(Boolean)
            .join(" ")
        : provider.status === "skipped"
          ? "Not searched: it does not offer downloads for this title."
          : provider.status === "searching"
            ? "Still being asked."
            : provider.kind === "library"
              ? `${plural(provider.accepted, "release")} of this title already in your account`
              : [
                  provider.received
                    ? `${plural(provider.received, "result")}, ${provider.accepted} usable`
                    : "No results",
                  took,
                ]
                  .filter(Boolean)
                  .join(" · ");
    return {
      key: provider.id ?? `${provider.name}-${index}`,
      name: provider.name,
      kind: provider.kind ? originKind(provider.kind) : "",
      tone:
        provider.status === "failed"
          ? "failed"
          : provider.status === "skipped" || provider.status === "searching"
            ? "idle"
            : "ok",
      line,
      setAside: Object.entries(provider.rejected ?? {})
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1])
        .map(
          ([reason, count]) => `${count.toLocaleString("en-US")} set aside: ${plainReason(reason)}`,
        ),
    };
  });
}

/** Several searches for one request, as one: what each origin did across all of them. */
export function mergeReports(reports: SourceSearchReport[]): SourceSearchReport | undefined {
  const last = reports.at(-1);
  if (!last) return undefined;
  const providers = new Map<string, SourceProviderReport>();
  for (const provider of reports.flatMap((report) => report.providers)) {
    const key = provider.id ?? provider.name;
    const merged = providers.get(key);
    if (!merged) {
      providers.set(key, { ...provider, rejected: { ...provider.rejected } });
      continue;
    }
    merged.received += provider.received;
    merged.accepted += provider.accepted;
    if (provider.ms !== undefined) merged.ms = (merged.ms ?? 0) + provider.ms;
    for (const [reason, count] of Object.entries(provider.rejected ?? {}))
      merged.rejected[reason] = (merged.rejected[reason] ?? 0) + count;
    // One search that got through says more than one that was skipped; a failure is always shown.
    if (provider.status === "failed" || merged.status === "skipped") {
      merged.status = provider.status;
      merged.message = provider.message;
    }
  }
  return {
    ...last,
    state: reports.every((report) => report.state === "missing_provider")
      ? "missing_provider"
      : reports.every((report) => report.state === "error")
        ? "error"
        : reports.some((report) => report.state === "matches")
          ? "matches"
          : "empty",
    sources: reports.flatMap((report) => report.sources),
    providers: [...providers.values()],
    warnings: [...new Set(reports.flatMap((report) => report.warnings))],
  };
}

export const failedOrigins = (report: SourceSearchReport) =>
  report.providers.filter((provider) => provider.status === "failed");

/** One sentence naming the origins that failed: "Alpha could not be searched: it took too long to answer." */
export function failureLine(report: SourceSearchReport) {
  const failed = failedOrigins(report);
  if (!failed.length) return "";
  if (failed.length === 1)
    return [
      `${failed[0]!.name} could not be searched: ${plainFailure(failed[0]!.message)}.`,
      standIn(failed[0]!),
    ]
      .filter(Boolean)
      .join(" ");
  return `${failed.map((provider) => provider.name).join(", ")} could not be searched.`;
}

export const setAsideCount = (report: SourceSearchReport) =>
  report.providers.reduce(
    (total, provider) =>
      total + Object.values(provider.rejected ?? {}).reduce((sum, count) => sum + count, 0),
    0,
  );

export type SourceProblem = {
  kind: "no-source" | "failed" | "empty" | "stopped";
  title: string;
  text: string;
};

/** Why a finished search has nothing to show, and what to do next. Undefined when it has rows. */
export function sourceProblem(
  report: SourceSearchReport | undefined,
  error: string,
): SourceProblem | undefined {
  if (error && !report)
    return {
      kind: "stopped",
      title: /cancel/i.test(error) ? "Search canceled" : "The search did not finish",
      text: /cancel/i.test(error) ? "Search again when you are ready." : error,
    };
  if (!report || report.sources.length) return undefined;
  if (report.state === "missing_provider")
    return {
      kind: "no-source",
      title: "No source set up",
      text: "MoviBox searches the add-ons and indexers you add. Add one in Settings.",
    };
  const failure = failureLine(report);
  if (failure)
    return {
      kind: "failed",
      title: "Your sources could not be searched",
      text: `${failure} Try again, or check the source in Settings.`,
    };
  const aside = setAsideCount(report);
  return {
    kind: "empty",
    title: "Nothing found yet",
    text: aside
      ? `Your sources sent ${plural(aside, "result")}, but none could be used. Open "Why so few results?" to see why, or monitor the title and MoviBox checks again on your schedule.`
      : "None of your sources has a release for this title yet. Monitor it and MoviBox checks again on your schedule.",
  };
}
