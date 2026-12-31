/** What the native updater reports. `update-live.ts` keeps a component in step with it. */
export type UpdateStatus = {
  state: string;
  message: string;
  version?: string;
  notes?: string;
  received?: number;
  total?: number;
  /**
   * What MoviBox does with the version it found: install it without asking, at the next start,
   * or ask. A phone that installs without asking waits until it is not in use.
   */
  step?: "install" | "announce" | "offer";
  /** MoviBox made this check by itself. */
  background?: boolean;
  /** Android would install this version by itself, and waits for a switch in its settings. */
  permission?: boolean;
  /** MoviBox started this install by itself. */
  automatic?: boolean;
  /** The version this start of MoviBox arrived at through an update. */
  installed?: string;
};

export const updateWorking = (status: UpdateStatus) =>
  ["checking", "downloading", "installing"].includes(status.state);

/**
 * A newer version can be installed from here. On a phone it may already be downloaded and
 * checked, which the status calls "ready".
 */
export const updateOffered = (status: UpdateStatus) =>
  ["available", "ready"].includes(status.state);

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
  // A phone that installs by itself says nothing until the new version is in.
  if (status.state === "ready" && status.background && status.step === "offer") {
    return `MoviBox ${status.version} is ready to install.`;
  }
  if (status.state === "error" && status.automatic) {
    return `MoviBox could not update itself. ${status.message}`;
  }
  return null;
}
