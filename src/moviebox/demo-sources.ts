import type { Source, SourceOrigin, SourceSearchReport } from "./source-rows";
import { hasDownloadSource, previewAddons, type SourceHealth } from "./source-setup.ts";

/** The preview's stand-ins for the user's own sources. Nothing here names or reaches a real one. */
const addon: SourceOrigin = { id: "demo-addon", name: "Demo add-on", kind: "addon" };
const indexer: SourceOrigin = { id: "demo-indexer", name: "Demo indexer", kind: "indexer" };
const open: SourceOrigin = { id: "demo-public", name: "Demo public search", kind: "public" };

type Wanted = { quality: string; language: string; maxSize: string };
type Title = { id: string; title: string; year: string };
type Draft = Partial<Source> & {
  origin: SourceOrigin;
  height: number;
  size: number;
  cached: boolean;
  /** The end of the made-up release name. */
  tail: string;
};

const drafts: Draft[] = [
  {
    origin: addon,
    height: 2160,
    type: "WEB-DL",
    hdr: "Dolby Vision",
    codec: "HEVC",
    audioFormat: "Atmos",
    languages: ["English"],
    size: 18.4,
    cached: true,
    seeders: 412,
    tail: "2160p.WEB-DL.DV.HEVC.Atmos",
  },
  {
    origin: indexer,
    height: 2160,
    type: "REMUX",
    hdr: "HDR10",
    codec: "HEVC",
    audioFormat: "DTS-HD MA 7.1",
    languages: ["English"],
    size: 54.2,
    cached: false,
    seeders: 96,
    tail: "2160p.UHD.BluRay.REMUX.HDR10.HEVC.DTS-HD.MA.7.1",
  },
  {
    origin: addon,
    height: 1080,
    type: "BluRay",
    codec: "AVC",
    audioFormat: "DD+ 5.1",
    languages: ["English"],
    size: 9.8,
    cached: true,
    seeders: 230,
    tail: "1080p.BluRay.x264.DDP5.1",
  },
  {
    origin: indexer,
    height: 2160,
    type: "WEB-DL",
    codec: "HEVC",
    audioFormat: "AAC 2.0",
    languages: ["French"],
    size: 14.6,
    cached: false,
    seeders: 58,
    tail: "FRENCH.2160p.WEB-DL.x265.AAC",
  },
  {
    origin: addon,
    height: 1080,
    type: "WEBRip",
    languages: [],
    size: 4.2,
    cached: true,
    direct: true,
    seeders: null,
    tail: "1080p.WEBRip",
  },
  {
    origin: open,
    height: 720,
    type: "WEB-DL",
    codec: "AVC",
    audioFormat: "AAC 2.0",
    languages: ["English", "French"],
    size: 2.9,
    cached: false,
    seeders: 12,
    tail: "MULTi.720p.WEB-DL.x264.AAC",
  },
  {
    origin: open,
    height: 0,
    type: "Cinema recording",
    cinema: true,
    languages: ["English"],
    size: 2.1,
    cached: false,
    seeders: 1530,
    tail: "HDCAM.x264",
  },
];

function wantedHeight(quality: string) {
  const height = /4K/i.test(quality) ? 2160 : Number(/(\d{3,4})p/.exec(quality)?.[1] ?? 0);
  return { height, exact: /only/i.test(quality) };
}

/** Whether a demo release meets what the search asked for, by the rules the desktop app states. */
function fit(draft: Draft, wanted: Wanted): string {
  const { height, exact } = wantedHeight(wanted.quality);
  if (draft.cinema && height > 0) return "Cinema recording";
  if (draft.height < height) return "Lower quality than you asked for";
  if (exact && draft.height > height) return "Higher quality than you asked for";
  // A release that states no language counts as the original audio, which the demo takes as wanted.
  const languages = draft.languages ?? [];
  const asked = wanted.language === "Original language" ? "English" : wanted.language;
  if (asked !== "Any language" && languages.length && !languages.includes(asked))
    return "Audio in another language";
  const limit = Number(wanted.maxSize);
  if (limit > 0 && draft.size > limit) return `Larger than your ${limit} GB limit`;
  return "";
}

const audioLabel = (languages: string[]) =>
  languages.length === 0
    ? "Language not stated"
    : languages.length > 2
      ? "Several languages"
      : languages.join(" + ");

function demoSource(
  draft: Draft,
  index: number,
  title: Title,
  wanted: Wanted,
  connected: boolean,
  episode?: string,
): Source {
  const { tail, ...fields } = draft;
  const languages = draft.languages ?? [];
  const note = fit(draft, wanted);
  const name = `${title.title.replace(/[^\p{L}\p{N}]+/gu, ".").replace(/^\.|\.$/g, "")}.${
    episode ?? title.year.slice(0, 4)
  }.${tail}-DEMO`;
  const blocked = !connected && !draft.direct;
  return {
    ...fields,
    id: `${title.id}-${episode ?? "movie"}-${index}`,
    name: `${draft.origin.name} · ${name}`,
    quality: [draft.height ? `${draft.height}p` : "", audioLabel(languages)]
      .filter(Boolean)
      .join(" · "),
    releaseTitle: name,
    audio: languages.length === 0 ? "unknown" : languages.length > 1 ? "multi" : "stated",
    audioLabel: audioLabel(languages),
    languages,
    group: "DEMO",
    seeders: draft.seeders ?? null,
    score: 100 - index * 10,
    direct: !!draft.direct,
    cinema: !!draft.cinema,
    fits: !note,
    fitNote: note || undefined,
    verification: "unverified",
    blocked,
    availability: blocked
      ? "Connect your debrid account to download this"
      : draft.direct
        ? "Direct link · demo"
        : draft.cached
          ? "Ready on the demo account"
          : "Not on the demo account yet · it is prepared first",
  };
}

const provider = (
  origin: SourceOrigin,
  status: "searched" | "failed" | "skipped",
  accepted: number,
  rejected: Record<string, number> = {},
  ms = 0,
  message = "",
) => ({
  ...origin,
  status,
  accepted,
  received: accepted + Object.values(rejected).reduce((sum, count) => sum + count, 0),
  rejected,
  ms,
  message,
});

/**
 * A made-up search result for the preview. The preview scenario and the demo settings pick which
 * state it shows: results, nothing found, sources that failed, or no source set up.
 */
export function demoSourceReport(
  title: Title,
  preferences: Wanted & {
    provider: boolean;
    addons: { id: string; name: string; enabled: boolean; capabilities?: string[] }[];
  },
  scenario = "normal",
  episode?: string,
): SourceSearchReport {
  const base = { requestId: "demo", startedAt: 0, finishedAt: 0, warnings: [] as string[] };
  if (!hasDownloadSource({ addons: previewAddons(preferences.addons) }))
    return { ...base, state: "missing_provider", summary: "", sources: [], providers: [] };
  if (scenario === "offline")
    return {
      ...base,
      state: "error",
      summary: "",
      sources: [],
      providers: [
        provider(addon, "failed", 0, {}, 20_000, "Service timed out"),
        provider(indexer, "failed", 0, {}, 310, "Service could not be reached"),
      ],
    };
  if (scenario === "no-source")
    return {
      ...base,
      state: "empty",
      summary: "",
      sources: [],
      providers: [
        provider(addon, "searched", 0, { "a different title": 4 }, 640),
        provider(indexer, "searched", 0, {}, 1180),
      ],
    };
  const connected = preferences.provider && scenario !== "provider-error";
  const sources = drafts.map((draft, index) =>
    demoSource(draft, index, title, preferences, connected, episode),
  );
  const from = (origin: SourceOrigin) =>
    sources.filter((source) => source.origin!.id === origin.id).length;
  return {
    ...base,
    state: "matches",
    summary: "",
    // Fitting releases lead, as the desktop search sends them.
    sources: [...sources].sort((a, b) => Number(b.fits) - Number(a.fits)),
    providers: [
      provider(
        addon,
        "searched",
        from(addon),
        { "a different title": 9, "looks fake or mislabeled": 2 },
        840,
      ),
      provider(indexer, "searched", from(indexer), { "a different title": 3 }, 1310),
      provider(open, "searched", from(open), { "looks fake or mislabeled": 5 }, 2260),
    ],
  };
}

/** What Settings shows for the preview's sources, in place of the desktop app's search record. */
export function demoSourceHealth(
  addons: { id: string; name: string; enabled: boolean }[],
  now: number,
): SourceHealth[] {
  return addons
    .filter((item) => item.id !== "cinemeta")
    .map((item, index) => ({
      id: item.id,
      name: item.name,
      kind: "addon" as const,
      lastSearchAt: now - (index + 2) * 60_000,
      lastOkAt: index === 1 ? now - 3 * 3_600_000 : now - (index + 2) * 60_000,
      lastError: index === 1 ? "it took too long to answer" : null,
      received: index === 1 ? 0 : 34,
      accepted: index === 1 ? 0 : 12,
      failures: index === 1 ? 3 : 0,
    }));
}
