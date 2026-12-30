import type { Preferences } from "./types.ts";

/** The languages MoviBox can look for, by name as the settings store them and by code. */
export const subtitleLanguages = [
  "English",
  "French",
  "Spanish",
  "Portuguese",
  "German",
  "Italian",
  "Japanese",
  "Korean",
];
export const subtitleLanguageCodes = ["en", "fr", "es", "pt", "de", "it", "ja", "ko"];
export const maxSubtitleLanguages = 4;

/** The name to show for a language, whether it arrives as a code or already as a name. */
export function languageName(value: string) {
  const known = subtitleLanguages[subtitleLanguageCodes.indexOf(value.toLowerCase())];
  return known ?? (subtitleLanguages.includes(value) ? value : value.toUpperCase());
}

export function languageCode(value: string) {
  const lower = value.toLowerCase();
  if (subtitleLanguageCodes.includes(lower)) return lower;
  return subtitleLanguageCodes[subtitleLanguages.indexOf(value)] ?? "";
}

/** A search starts on the language chosen in Settings. */
export function startLanguages(preferred?: string) {
  return [languageCode(preferred ?? "") || "en"];
}

/** Adds or takes away one language, keeping at least one and at most four. */
export function toggleLanguage(selected: string[], code: string) {
  if (selected.includes(code))
    return selected.length > 1 ? selected.filter((value) => value !== code) : selected;
  return selected.length < maxSubtitleLanguages ? [...selected, code] : selected;
}

export type SubtitleMatch = "hash" | "release" | "title";
export type SubtitleOrigin = { id: string; name: string; kind: "addon" | "opensubtitles" };
export type SubtitleCandidate = {
  id: string;
  origin: SubtitleOrigin;
  release: string;
  language: string;
  variant?: string | null;
  match: SubtitleMatch;
  hearingImpaired: boolean;
  machineTranslated: boolean;
  forced: boolean;
  trusted?: boolean;
  downloads?: number | null;
  /** Saved for this video before, then replaced or found unusable. */
  tried: boolean;
  current: boolean;
};
export type SubtitleCurrent = {
  file: string;
  origin?: string | null;
  release?: string | null;
  match?: SubtitleMatch | null;
  manual?: boolean | null;
};
export type SubtitleLanguageResult = {
  language: string;
  name: string;
  current: SubtitleCurrent | null;
  /** The video file itself already carries a track in this language. */
  embedded: boolean;
  total: number;
  candidates: SubtitleCandidate[];
};
export type SubtitleProblem = { code: string; message: string };
export type SubtitleSource = {
  id: string;
  name: string;
  kind: "addon" | "opensubtitles";
  state: "ok" | "empty" | "failed" | "skipped";
  found: number;
  message?: string | null;
};
export type SubtitleAccount = {
  state:
    | "disconnected"
    | "unreadable"
    | "wrong_password"
    | "limit"
    | "refused"
    | "key_only"
    | "expired"
    | "connected";
  signedIn?: boolean;
  /** A password is saved in the system keychain, so the session renews by itself. */
  renews?: boolean;
  sessionUntil?: number | null;
  limitUntil?: number | null;
  remaining?: number | null;
  allowed?: number | null;
  checkedAt?: number | null;
  /** The tool that reads the tracks inside a video file is installed. */
  embeddedTracks?: boolean;
};
export type SubtitleSearch = {
  video: {
    label: string;
    file: string;
    missing: boolean;
    series: boolean;
    season?: number | null;
    episodes: number[];
  };
  ready: boolean;
  problems: SubtitleProblem[];
  sources: SubtitleSource[];
  languages: SubtitleLanguageResult[];
  account?: SubtitleAccount;
};

/** How well a subtitle fits this exact file, in the three steps the search can tell apart. */
export function matchLabel(match: SubtitleMatch, series: boolean) {
  if (match === "hash") return "Same file";
  if (match === "release") return "Same release";
  return series ? "Same episode only" : "Same movie only";
}

export function matchNote(match: SubtitleMatch, series: boolean) {
  if (match === "hash") return "Made for this exact video file, so the timing should fit.";
  if (match === "release")
    return "Made for the same release as this file, so the timing should fit.";
  return `Made for this ${series ? "episode" : "movie"}, but for a release that may be cut or timed differently.`;
}

export type SubtitleFlag = { label: string; note: string; tone?: "warning" };

export function candidateFlags(candidate: SubtitleCandidate): SubtitleFlag[] {
  const flags: SubtitleFlag[] = [];
  if (candidate.variant)
    flags.push({ label: candidate.variant, note: "The regional variant of this language." });
  if (candidate.hearingImpaired)
    flags.push({
      label: "Hearing impaired",
      note: "Also describes sounds and names who is speaking.",
    });
  if (candidate.machineTranslated)
    flags.push({
      label: "Machine translated",
      note: "Translated by software, not by a person. Quality varies.",
      tone: "warning",
    });
  if (candidate.forced)
    flags.push({
      label: "Forced",
      note: "Covers only the parts spoken in another language, not the whole video.",
      tone: "warning",
    });
  if (candidate.trusted)
    flags.push({ label: "Trusted uploader", note: "Uploaded by a trusted OpenSubtitles member." });
  if (candidate.tried)
    flags.push({ label: "Tried before", note: "You already replaced this one for this video." });
  return flags;
}

/** What "Try another" would save: the best subtitle that is not in use and was not tried. */
export function nextCandidate(result: SubtitleLanguageResult) {
  return result.candidates.find((candidate) => !candidate.current && !candidate.tried);
}

/** Where subtitles can come from with the current settings, before asking anything. */
export function subtitleSetup(preferences: Preferences) {
  const account = !!preferences.subtitlesAccount?.connected;
  const addons =
    preferences.subtitleAddons === false
      ? []
      : preferences.addons
          .filter((addon) => addon.enabled && addon.capabilities?.includes("subtitles"))
          .map((addon) => addon.name);
  return { account, addons, ready: account || addons.length > 0 };
}

/** One line per source saying what it answered, so a failing source is never hidden. */
export function sourceSummary(source: SubtitleSource) {
  if (source.state === "ok")
    return `${source.name} · ${source.found} ${source.found === 1 ? "subtitle" : "subtitles"}`;
  if (source.state === "empty") return `${source.name} · nothing for this video`;
  const reason = source.message?.trim();
  if (source.state === "skipped") return `${source.name} · not asked${reason ? `: ${reason}` : ""}`;
  return `${source.name} · could not be reached${reason ? `: ${reason}` : ""}`;
}

export type AccountSummary = {
  label: string;
  tone: "info" | "success" | "warning" | "error";
  detail: string;
  /** Whether the next step is to connect, to connect again, or nothing. */
  action: "connect" | "reconnect" | "none";
};

/** The OpenSubtitles account as it really is. `until` is the limit's end, already formatted. */
export function accountSummary(account: SubtitleAccount | undefined, until = ""): AccountSummary {
  const state = account?.state ?? "disconnected";
  if (state === "disconnected")
    return {
      label: "Not connected",
      tone: "info",
      detail: "Connect your OpenSubtitles account to search it. Subtitle add-ons work without one.",
      action: "connect",
    };
  if (state === "unreadable")
    return {
      label: "Saved sign-in cannot be read",
      tone: "error",
      detail:
        "MoviBox could not read the saved OpenSubtitles sign-in from the system keychain. Connect again.",
      action: "reconnect",
    };
  if (state === "wrong_password")
    return {
      label: "Password refused",
      tone: "error",
      detail:
        "OpenSubtitles no longer accepts the saved password, so MoviBox stopped signing in. Connect again with your current password. Until then only your API key is used, which allows fewer downloads.",
      action: "reconnect",
    };
  if (state === "limit")
    return {
      label: "Daily limit reached",
      tone: "warning",
      detail: `OpenSubtitles will not hand out more subtitle files${until ? ` until ${until}` : " for now"}. Searching still works, and subtitle add-ons are not affected.`,
      action: "none",
    };
  if (state === "refused")
    return {
      label: "API key refused",
      tone: "error",
      detail:
        "OpenSubtitles refused the last request made with this API key. Check the key on your OpenSubtitles account, then connect again.",
      action: "reconnect",
    };
  if (state === "expired")
    return {
      label: "Session expired",
      tone: "warning",
      detail:
        "The saved sign-in has run out and no password is saved to renew it. Connect again to use your account's daily allowance. Until then only your API key is used.",
      action: "reconnect",
    };
  const left =
    typeof account?.remaining === "number"
      ? ` ${account.remaining}${typeof account.allowed === "number" ? ` of ${account.allowed}` : ""} downloads left today.`
      : "";
  if (state === "key_only")
    return {
      label: "Connected with an API key only",
      tone: "info",
      detail: `Searching works. Without a username and password, OpenSubtitles allows only a few downloads a day.${left}`,
      action: "none",
    };
  return {
    label: "Connected",
    tone: "success",
    detail: `${account?.renews ? "Signed in. MoviBox signs in again by itself when the session runs out." : "Signed in."}${left}`,
    action: "none",
  };
}
