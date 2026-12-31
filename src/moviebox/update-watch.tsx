import { useEffect, useRef } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { navigate, useRoute } from "./routing";
import { notify } from "./store";
import { useUpdateStatus } from "./update-live";
import { updateNotice, updateOffered, updateProgress, updateTakesOver } from "./update-status";

/**
 * Follows the updater from anywhere in the app: holds the window while MoviBox installs an update
 * by itself, and says in passing what a check in the background found.
 */
export function UpdateWatch() {
  const { status } = useUpdateStatus();
  const { page, detail } = useRoute();
  const onUpdates = page === "settings" && detail === "Updates";
  const told = useRef("");
  const welcomed = useRef(false);
  useEffect(() => {
    if (!status.installed || welcomed.current) return;
    welcomed.current = true;
    notify(`MoviBox was updated to ${status.installed}.`);
  }, [status.installed]);
  useEffect(() => {
    const text = updateNotice(status);
    // The status arrives as an event and again when it is read, and is said once.
    if (!text || told.current === text) return;
    told.current = text;
    if (updateOffered(status) && onUpdates) return;
    notify(
      text,
      updateOffered(status)
        ? { label: "View", run: () => navigate("settings", "Updates") }
        : undefined,
    );
  }, [status, onUpdates]);
  if (!updateTakesOver(status)) return null;
  const progress = updateProgress(status);
  return (
    <Dialog.Root open modal disablePointerDismissal>
      <Dialog.Portal className="modal-layer">
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Viewport className="modal-viewport">
          <Dialog.Popup className="modal modal-compact" initialFocus={true}>
            <div className="modal-header">
              <div>
                <Dialog.Title>Updating MoviBox</Dialog.Title>
                <Dialog.Description>
                  Version {status.version} is being installed. MoviBox restarts by itself in a
                  moment, and downloads and monitors carry on afterwards.
                </Dialog.Description>
              </div>
            </div>
            <div className="modal-body">
              <p role="status">
                {status.state === "installing"
                  ? "Installing…"
                  : progress != null
                    ? `${progress}% downloaded`
                    : "Downloading…"}
              </p>
              <div className="progress primary-text">
                <span
                  style={{ width: `${status.state === "installing" ? 100 : (progress ?? 0)}%` }}
                />
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
