import { useEffect, useMemo, useState } from "react";
import { native, useSources } from "./backend";
import { demoArrival, demoArrivalSteps, liveSearch, type LiveSearch } from "./deadeye";
import { demoSourceReport } from "./demo-sources";
import { enqueue } from "./model";
import { navigate } from "./routing";
import { defaultSource, sourceProblem, sourceViews, type SourceSearchReport } from "./source-rows";
import { notify, runBackend, updateDemo, useSlice } from "./store";
import { Confirm } from "./ui";
import type { Media } from "./types";

export type EpisodeTarget = { season: number; episode: number };

const episodeCode = (target: EpisodeTarget) =>
  `S${String(target.season).padStart(2, "0")}E${String(target.episode).padStart(2, "0")}`;

/**
 * The preview's search arrives the way the desktop app's does: one source after the other, each
 * release shown before the account has said whether it is ready. `key` names the search.
 */
function useDemoArrival(report: SourceSearchReport | undefined, key: string): LiveSearch {
  const [at, setAt] = useState({ key: "", step: 0 });
  useEffect(() => {
    if (native) return;
    const timers = demoArrivalSteps
      .slice(1)
      .map((step, index) => window.setTimeout(() => setAt({ key, step: index + 1 }), step.after));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [key]);
  const step = demoArrivalSteps[at.key === key ? at.step : 0]!;
  const shown = report && demoArrival(report, step.answered, step.checked);
  return liveSearch(shown?.partial ? { partial: shown } : { result: shown }, !!shown?.partial);
}

/**
 * The sources of a movie, or of one episode, with the chosen one, the destination and the
 * download itself. Shared by the inspector, the movie page and the episode dialog.
 */
export function useSourceDownload(
  media: Media,
  {
    target,
    folder,
    onQueued,
  }: { target?: EpisodeTarget; folder?: string; onQueued?: () => void } = {},
) {
  const preferences = useSlice("preferences");
  const scenario = useSlice("scenario");
  const live = useSources(media, {
    quality: preferences.quality,
    language: preferences.language,
    season: target?.season,
    episode: target?.episode,
  });
  const code = target && episodeCode(target);
  const preview = useMemo(
    () => (native ? undefined : demoSourceReport(media, preferences, scenario, code)),
    [media, preferences, scenario, code],
  );
  const arriving = useDemoArrival(preview, `${media.id} ${code ?? ""}`);
  const { shown, report, asking } = native ? live : arriving;
  // Nothing to list yet. Releases are listed while the other sources are still being asked.
  const loading = native ? live.waiting : scenario === "loading" || arriving.waiting;
  const error = native ? live.error : "";
  const rows = useMemo(() => sourceViews(shown?.sources ?? []), [shown]);
  const [chosen, setChosen] = useState("");
  const release = rows.find((row) => row.id === chosen) ?? defaultSource(rows);
  const [destination, setDestination] = useState(
    folder ??
      (native ? preferences.folder : `${preferences.folder} / ${media.title} (${media.year})`),
  );
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const connected = native ? !!preferences.provider : scenario !== "provider-error";
  const ready = !loading && !!release && !release.blocked && release.state !== "checking";
  const download = async () => {
    if (busy || !release) return;
    if (native) {
      if (release.blocked) return;
      setBusy(true);
      try {
        await runBackend("enqueue", { id: release.id, destination });
        setConfirm(false);
        notify("Download queued.", { label: "View queue", run: () => navigate("downloads") });
        onQueued?.();
      } catch {
        /* The backend error is shown by runBackend. */
      } finally {
        setBusy(false);
      }
      return;
    }
    if (scenario === "storage-error" || destination.includes("External")) {
      notify("Destination unavailable. Choose a folder on this device.");
      return;
    }
    if (!preferences.provider || scenario === "provider-error") {
      notify("Connect the demo provider in Settings first.", {
        label: "Settings",
        run: () => navigate("settings", "Providers"),
      });
      return;
    }
    setBusy(true);
    window.setTimeout(() => {
      updateDemo((state) => {
        const result = enqueue(state, {
          mediaId: media.id,
          quality: `${release.headline} · ${release.audio}`,
          size: release.size ?? 0,
          destination,
          episodes: target ? [target.episode] : [],
          season: target?.season ?? 1,
          uncached: release.state === "prepare",
        });
        notify(
          result.added ? "Added to demo Downloads. No live transfer started." : result.reason!,
          {
            label: result.added ? "View queue" : "View library",
            run: () => navigate(result.added ? "downloads" : "library"),
          },
        );
        if (result.added) onQueued?.();
        return result.state;
      });
      setBusy(false);
    }, 350);
  };
  return {
    rows,
    release,
    choose: setChosen,
    destination,
    setDestination,
    busy,
    ready,
    /** False while the debrid account that downloads is not connected. */
    connected,
    /** Why there is nothing to choose from, once the search has finished. */
    problem: loading ? undefined : sourceProblem(report, error),
    search: { loading, asking, report, error, retry: live.retry },
    confirm,
    closeConfirm: () => setConfirm(false),
    download,
    /** A release the account does not hold yet is prepared first, which the user confirms. */
    start: () => {
      if (!ready || busy) return;
      if (release.state === "prepare") setConfirm(true);
      else void download();
    },
  };
}
export type SourceDownload = ReturnType<typeof useSourceDownload>;

export function PrepareConfirm({ download }: { download: SourceDownload }) {
  return (
    <Confirm
      title="Prepare this release first?"
      description={
        native
          ? "Your debrid account does not hold this release yet. It fetches it first, which can take a while; MoviBox waits and then downloads the file."
          : "This preview creates a Preparing job without a transfer."
      }
      confirm="Prepare and download"
      danger={false}
      onClose={download.closeConfirm}
      onConfirm={download.download}
    />
  );
}

/**
 * Single-key shortcuts for the open title. They stand down while typing, while a dialog is
 * open, and whenever a modifier is held, so the user's own shortcuts always win.
 */
export function useTitleKeys(keys: Record<string, () => void>) {
  const { shortcuts } = useSlice("preferences");
  useEffect(() => {
    const taken = new Set(Object.values(shortcuts));
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        target.closest("[role=dialog],input,textarea,select,[role=textbox],[contenteditable]")
      )
        return;
      const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
      // Enter on a focused control belongs to that control.
      if (key === "Enter" && target.closest("button,a,[role=button],[role=radio],[role=tab]"))
        return;
      const run = keys[key];
      if (!run || taken.has(key)) return;
      event.preventDefault();
      run();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });
}
