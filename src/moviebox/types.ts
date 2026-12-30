export type Page =
  | "discover"
  | "downloads"
  | "history"
  | "monitoring"
  | "library"
  | "settings"
  | "setup";
export type Media = {
  tmdbId?: number;
  catalog?: string;
  id: string;
  title: string;
  description?: string;
  year: string;
  kind: "movie" | "series";
  genre: string;
  genres: string[];
  runtime: string;
  rating: number;
  poster: string;
  backdrop?: string;
  logo?: string;
  director?: string;
  cast?: string[];
  trailer?: string;
  episodes: { title: string; season: number; episode: number; released: string }[];
};
export type JobStatus =
  | "active"
  | "queued"
  | "paused"
  | "failed"
  | "completed"
  | "preparing"
  | "scheduled"
  | "canceled";
export type SubtitleTask = {
  ruleId?: string;
  reason?: string;
  id: string;
  jobId?: string;
  label?: string;
  bundleId?: string;
  season?: number;
  episodes?: number[];
  state: string;
  message: string;
  language: string;
  nextCheckAt: number;
  quotaUntil?: number;
};
export type Job = {
  provider?: string;
  cloud?: {
    provider: string;
    phase: string;
    message: string;
    progress: number;
    lastCheckedAt: number;
    nextCheckAt: number;
  };
  subtitles?: SubtitleTask[];
  bundleId?: string;
  id: string;
  mediaId: string;
  label: string;
  quality: string;
  size: number;
  progress: number;
  status: JobStatus;
  speed: number;
  destination: string;
  episodes: number[];
  season: number;
  events: string[];
  error?: string;
  receivedBytes?: number;
  createdAt?: number;
  updatedAt?: number;
  completedAt?: number;
  attempt?: number;
  trigger?: "manual" | "monitoring";
  ruleId?: string;
};
export type DownloadHistoryEntry = {
  id: string;
  jobId: string;
  mediaId: string;
  label: string;
  status: "completed" | "failed" | "canceled";
  quality: string;
  provider?: string;
  destination: string;
  size: number;
  season: number;
  episodes: number[];
  attempt: number;
  startedAt: number;
  finishedAt: number;
  trigger: "manual" | "monitoring";
  ruleId?: string;
  bundleId?: string;
  error?: string;
  fileExists: boolean;
  events: string[];
};
export type Rule = {
  scheduleMode?: "manual" | "scheduled";
  subtitleExisting?: boolean;
  subtitleRepair?: { queued: number; videos: number; missing: number };
  subtitleMode?: "global" | "off" | "custom";
  subtitleLanguages?: string[];
  running?: boolean;
  nextCheckAt?: number | null;
  lastCheckedAt?: number;
  episodes?: number[];
  id: string;
  mediaId: string;
  name: string;
  quality: string;
  language: string;
  frequency: string;
  cron: string;
  timezone: string;
  window: string;
  destination: string;
  skipExisting: boolean;
  /** Looks for a better copy, at `quality`, of files the library already has. */
  upgrade?: boolean;
  /** Upgrade rules only: also ask for this picture format. Without it only resolution counts. */
  upgradePicture?: "hdr" | "dv";
  /** Upgrade rules only: the engine moves the replaced file to the Trash by itself. */
  trashReplaced?: boolean;
  /** Upgrade rules only: set by a check while a better release is queued or downloading. */
  upgradeFound?: boolean;
  future: boolean;
  season: number;
  status: "active" | "paused" | "error" | "complete";
  result: string;
  history: string[];
  /** Series only: what the monitor downloads. A rule without it keeps the `future`/`season` meaning. */
  scope?: "new" | "all" | "season";
  /** Written by every check next to `result`: "found", "searching", "needs_provider", … */
  resultCode?: string;
  outcome?: RuleOutcome;
  createdAt?: number;
};
/** What the last check of a monitor counted, and why nothing was taken or a download failed. */
export type RuleOutcome = {
  found: number;
  downloading: number;
  waiting: number;
  failed: number;
  watched: number;
  owned: number;
  nextAirAt: number | null;
  /** Like "S02E05". */
  nextEpisode: string | null;
  reason: string | null;
};
export type LibraryEntry = {
  subtitles?: Job["subtitles"];
  /** The monitor whose download produced this file. */
  ruleId?: string;
  id: string;
  mediaId: string;
  quality: string;
  size: number;
  missing: boolean;
  episodes: number[];
  season: number;
  path: string;
  /** Files this one replaced that are still on disk. */
  olderFiles?: Pick<
    LibraryEntry,
    "id" | "mediaId" | "quality" | "size" | "episodes" | "season" | "path"
  >[];
};
export type RecentSearch = {
  id: string;
  query: string;
  mediaId?: string;
  title?: string;
  kind?: "movie" | "series";
  searchedAt: number;
};
export type WatchState = {
  mediaId: string;
  movieWatchedAt?: number;
  episodes: { season: number; episode: number; watchedAt: number }[];
  updatedAt: number;
};
export type Preferences = {
  autoCheckUpdates?: boolean;
  autoInstallUpdates?: boolean;
  customCursor?: boolean;
  catalogProvider?: "addons" | "tmdb";
  catalogLanguage?: string;
  tmdbConnected?: boolean;
  traktConnected?: boolean;
  traktUser?: string;
  traktSync?: boolean;
  defaultProvider?: "torbox" | "realdebrid";
  providerAccounts?: Record<string, { connected: boolean }>;
  subtitlesEnabled?: boolean;
  subtitleLanguage?: string;
  subtitleAddons?: boolean;
  subtitleExactOnly?: boolean;
  subtitleHearingImpaired?: "avoid" | "allow" | "prefer";
  subtitlesAccount?: { connected: boolean; signedIn?: boolean };
  provider: boolean;
  sourcePreference: string;
  sourceTimeout: string;
  addons: {
    id: string;
    name: string;
    /** The add-on's site only. The desktop app never sends the full link to the interface. */
    url: string;
    enabled: boolean;
    capabilities?: string[];
    /** Where a link with a key in it is kept; absent for a link without one. */
    link?: "kept" | "settings" | "missing";
  }[];
  folder: string;
  movieFolder: string;
  seriesFolder: string;
  naming: string;
  reserve: string;
  cleanup: boolean;
  quality: string;
  language: string;
  maxSize: string;
  concurrency: string;
  bandwidth: string;
  retries: string;
  duplicates: boolean;
  frequency: string;
  cron: string;
  timezone: string;
  transferWindow: string;
  autoStart: boolean;
  background: boolean;
  catchUp: boolean;
  sidebarCollapsed: boolean;
  iconStyle?: string;
  theme: string;
  accent: string;
  density: string;
  radius: string;
  glass: boolean;
  shadows: boolean;
  motion: string;
  notifications: boolean;
  notifyComplete: boolean;
  notifyError: boolean;
  notifyMatch: boolean;
  notifyStale: boolean;
  notifyTitles: boolean;
  notifySound: boolean;
  quietHours: string;
  shortcuts: Record<string, string>;
  setupComplete: boolean;
};
export type Scenario =
  | "normal"
  | "empty"
  | "offline"
  | "no-source"
  | "provider-error"
  | "storage-error"
  | "loading";
export type Preparation = {
  id: string;
  title: string;
  season: number;
  state: string;
  message: string;
  nextCheckAt: number;
};
/** One entry of the in-app notification list. */
export type AppNotification = {
  id: string;
  at: number;
  kind: "ready" | "failed" | "upgraded" | "attention" | "found" | "stale";
  title: string;
  body: string;
  /** The download, library file or monitor it concerns. */
  target: { page: "downloads" | "library" | "monitoring"; id: string };
  read: boolean;
};
export type DemoState = {
  notifications?: AppNotification[];
  subtitleTasks?: SubtitleTask[];
  searches?: SearchTask[];
  preparations?: Preparation[];
  indexers?: Indexer[];
  bundles?: Bundle[];
  version: 1;
  jobs: Job[];
  history: DownloadHistoryEntry[];
  recentSearches: RecentSearch[];
  watchStates: WatchState[];
  rules: Rule[];
  library: LibraryEntry[];
  preferences: Preferences;
  scenario: Scenario;
};

export type Indexer = {
  id: string;
  name: string;
  origin: string;
  enabled: boolean;
  hasKey: boolean;
  capabilities: Record<string, unknown>;
};
export type BundleRow = {
  episode: number;
  title: string;
  status: "existing" | "ready" | "pending" | "missing";
  reason: string;
  sourceId?: string;
  sourceName?: string;
  filename?: string;
  size?: number;
  quality?: string;
  languageEvidence: string;
  pack: boolean;
};
export type Bundle = {
  health?: {
    videos: number;
    total: number;
    subtitles: {
      language: string;
      ready: number;
      total: number;
      waiting: number;
      failed: number;
      /** Videos for which the search ended without a subtitle. */
      missing?: number;
    }[];
  };
  id: string;
  mediaId: string;
  title: string;
  season: number;
  createdAt: number;
  sourceCount: number;
  jobIds: string[];
  rows: BundleRow[];
  unresolved: number[];
};

export type SearchTask = {
  id: string;
  kind: "bundle" | "sources";
  mediaId: string;
  title: string;
  state: "queued" | "running" | "complete" | "error" | "canceled";
  message: string;
  destination?: string;
  createdAt: number;
  request: {
    id: string;
    season?: number;
    episodes?: number[];
    method?: string;
    quality?: string;
    language?: string;
  };
};
