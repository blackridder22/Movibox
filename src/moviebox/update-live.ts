import { useEffect, useState } from "react";
import { backend, native } from "./backend";
import type { UpdateStatus } from "./update-status";

/** The updater's status, read once and then followed as it changes. */
export function useUpdateStatus() {
  const [status, setStatus] = useState<UpdateStatus>({
    state: native ? "loading" : "preview",
    message: native ? "Reading update status…" : "Update checks are available in the desktop app.",
  });
  const [error, setError] = useState("");
  useEffect(() => {
    if (!native) return;
    let canceled = false;
    let cleanup: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const unlisten = await listen<UpdateStatus>("movibox://update", ({ payload }) => {
        if (!canceled) setStatus(payload);
      });
      if (canceled) {
        unlisten();
        return;
      }
      cleanup = unlisten;
      const current = await backend<UpdateStatus>("updates.status");
      if (!canceled) setStatus(current);
    })().catch(() => {
      if (!canceled) setError("Could not read update status.");
    });
    return () => {
      canceled = true;
      cleanup?.();
    };
  }, []);
  return { status, setStatus, error, setError };
}
