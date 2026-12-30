/** What the native updater reports. `update-live.ts` keeps a component in step with it. */
export type UpdateStatus = {
  state: string;
  message: string;
  version?: string;
  notes?: string;
  received?: number;
  total?: number;
  /** What MoviBox does with the version it found: install it now, at the next start, or ask. */
  step?: "install" | "announce" | "offer";
  /** MoviBox made this check by itself. */
  background?: boolean;
  /** MoviBox started this install by itself. */
  automatic?: boolean;
  /** The version this start of MoviBox arrived at through an update. */
  installed?: string;
};

export const updateWorking = (status: UpdateStatus) =>
  ["checking", "downloading", "installing"].includes(status.state);

/** No update can be checked for in this build or package. */
export const updateOff = (status: UpdateStatus) =>
  ["unconfigured", "unsupported"].includes(status.state);

export function updateProgress(status: UpdateStatus): number | null {
  if (!status.total || status.received == null) return null;
  return Math.min(100, Math.round((status.received / status.total) * 100));
}

/** MoviBox is installing by itself, which holds the whole window until it restarts. */
export const updateTakesOver = (status: UpdateStatus) =>
  status.automatic === true && ["downloading", "installing"].includes(status.state);

/**
 * What to say in passing when the status changes while the person is somewhere else in the app.
 * A check they asked for answers on the Updates page itself.
 */
export function updateNotice(status: UpdateStatus): string | null {
  if (status.state === "available" && status.background && status.step !== "install") {
    return status.step === "announce"
      ? `MoviBox ${status.version} is available. It installs the next time MoviBox starts.`
      : `MoviBox ${status.version} is available.`;
  }
  if (status.state === "error" && status.automatic) {
    return `MoviBox could not update itself. ${status.message}`;
  }
  return null;
}
