import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { liveSearch } from "./deadeye";
import { catalog, registerMedia } from "./model";
import type { SourceSearchReport } from "./source-rows";
import type { DemoState, Media, SearchTask } from "./types";

export type { Source, SourceSearchReport } from "./source-rows";
export const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export type LogEntry = { at: number; level: string; area: string; message: string };
export type Snapshot = DemoState & { media: Media[]; logs: LogEntry[] };
export async function backend<T = unknown>(action: string, input: unknown = {}): Promise<T> {
  if (!native)
    throw new Error(
      "Open the desktop app to use the native backend. This browser is the UI preview.",
    );
  try {
    return await invoke<T>("moviebox_request", { action, input });
  } catch (error) {
    throw new Error(
      typeof error === "string"
        ? error
        : error instanceof Error
          ? error.message
          : "Backend request failed",
    );
  }
}
// Links leave the app through the system browser; the preview has only its own window.
export async function openExternal(url: string) {
  if (!native) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}
export async function subscribeBackend(refresh: () => void) {
  await listen<string>("movibox://navigate", ({ payload }) => {
    if (payload === "settings") window.location.hash = "/settings/Providers";
  });
  return listen("movibox://backend-changed", refresh);
}
export function useCatalog(kind: string, query: string, catalogSettings = "", enabled = true) {
  const [revision, setRevision] = useState(0);
  const base = JSON.stringify([kind, query, revision, catalogSettings]);
  const [page, setPage] = useState({ base: "", skip: 0 });
  const skip = page.base === base ? page.skip : 0;
  const [result, setResult] = useState({
    base: "",
    skip: -1,
    items: native ? ([] as Media[]) : catalog,
    error: "",
    warning: "",
    hasMore: false,
    nextSkip: 0,
  });
  useEffect(() => {
    if (!native || !enabled) return;
    let canceled = false;
    const timer = setTimeout(
      () => {
        void backend<{ items: Media[]; hasMore?: boolean; nextSkip?: number; warning?: string }>(
          "catalog",
          { kind, query, skip },
        )
          .then((response) => {
            if (canceled) return;
            registerMedia(response.items);
            setResult((old) => ({
              base,
              skip,
              items: [
                ...new Map(
                  [...(skip && old.base === base ? old.items : []), ...response.items].map((m) => [
                    m.id,
                    m,
                  ]),
                ).values(),
              ],
              error: "",
              warning: response.warning ?? "",
              hasMore: !!response.hasMore,
              nextSkip: response.nextSkip ?? skip + response.items.length,
            }));
          })
          .catch((e: Error) => {
            if (!canceled)
              setResult((old) => ({
                ...old,
                base,
                skip,
                error: e.message,
                items: skip && old.base === base ? old.items : [],
                hasMore: false,
              }));
          });
      },
      query ? 250 : 0,
    );
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [base, enabled, kind, query, skip]);
  return {
    items: !native || result.base === base ? result.items : [],
    loading: native && enabled && result.base !== base,
    loadingMore: native && result.base === base && result.skip !== skip,
    error: result.base === base ? result.error : "",
    warning: result.base === base ? result.warning : "",
    hasMore: result.base === base && result.hasMore,
    loadMore: () => setPage({ base, skip: result.nextSkip }),
    retry: () => setRevision((v) => v + 1),
  };
}
export function useBackgroundSearch<T>(
  kind: "bundle" | "sources",
  request: object,
  destination?: string,
  searchId?: string,
) {
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify(request);
  const identity = JSON.stringify([kind, key, destination, searchId, revision]);
  type Task = SearchTask & { result?: T; partial?: T };
  const [result, setResult] = useState<{
    identity: string;
    task?: Task;
    error: string;
  }>({ identity: "", error: "" });
  const task = result.identity === identity ? result.task : undefined;
  const error = result.identity === identity ? result.error : "";
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let id = "";
    // The search is read again every second and whenever it says it has something new, so an
    // answer that was asked for earlier must not replace one that was asked for later.
    let asked = 0;
    let shown = 0;
    const read = () => {
      const turn = ++asked;
      void backend<Task>("search.get", { id })
        .then((next) => turn > shown && receive(next, turn))
        .catch(fail);
    };
    const receive = (next: Task, turn: number) => {
      if (disposed) return;
      shown = turn;
      id = next.id;
      setResult({
        identity,
        task: next,
        error: next.state === "error" || next.state === "canceled" ? next.message : "",
      });
      clearTimeout(timer);
      if (next.state === "queued" || next.state === "running") timer = setTimeout(read, 1000);
    };
    const fail = (e: Error) => {
      if (!disposed)
        setResult((old) => ({
          identity,
          task: old.identity === identity ? old.task : undefined,
          error: e.message,
        }));
    };
    const progress = listen<string>("movibox://search-progress", ({ payload }) => {
      if (!disposed && payload === id) read();
    });
    void (
      searchId && revision === 0
        ? backend<Task>("search.get", { id: searchId })
        : backend<Task>("search.start", {
            kind,
            request: JSON.parse(key),
            destination,
            force: revision > 0,
          })
    )
      .then((next) => receive(next, ++asked))
      .catch(fail);
    return () => {
      disposed = true;
      clearTimeout(timer);
      void progress.then((stop) => stop());
    };
  }, [identity, kind, key, destination, searchId, revision]);
  return {
    task,
    error,
    loading: native && !error && (!task || task.state === "queued" || task.state === "running"),
    retry: () => setRevision((v) => v + 1),
    cancel: async () => {
      if (task) {
        await backend("search.cancel", { id: task.id });
        setResult({
          identity,
          task: { ...task, state: "canceled", message: "Canceled by you" },
          error: "Search canceled",
        });
      }
    },
  };
}
/**
 * Every release the user's sources have for a movie or one episode. The search is lenient: a
 * release that misses the wanted quality, audio or size is kept and marked as not fitting.
 */
export function useSources(
  media: Media,
  wanted: { quality: string; language: string; season?: number; episode?: number },
) {
  const search = useBackgroundSearch<SourceSearchReport>("sources", {
    id: media.id,
    kind: media.kind,
    season: wanted.season,
    episode: wanted.episode,
    quality: wanted.quality,
    language: wanted.language,
    lenient: true,
  });
  return {
    ...liveSearch(search.task, search.loading),
    loading: search.loading,
    error: search.error,
    retry: search.retry,
    cancel: search.cancel,
  };
}
