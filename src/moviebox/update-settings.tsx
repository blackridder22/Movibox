import { useEffect, useState } from "react";
import { Download, RefreshCw } from "./icons";
import { backend, native } from "./backend";
import { worded } from "./device";
import { preference, useSlice } from "./store";
import { Presence } from "./motion";
import { Banner, Button, Modal, SettingRow, Toggle } from "./ui";
import { useUpdateStatus } from "./update-live";
import {
  updateOff,
  updateOffered,
  updateProgress,
  updateWorking,
  type UpdateStatus,
} from "./update-status";

export function UpdateSettings() {
  const preferences = useSlice("preferences");
  const { status, setStatus, error, setError } = useUpdateStatus();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setError("");
    setBusy(true);
    try {
      setStatus(await backend<UpdateStatus>("updates.check"));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // The switch is in Android's settings, so the answer is read again once MoviBox is back on
  // screen.
  const asksLeave = status.permission === true;
  useEffect(() => {
    if (!asksLeave) return;
    const back = () => {
      if (document.hidden) return;
      void backend<UpdateStatus>("updates.check")
        .then(setStatus)
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [asksLeave, setStatus]);
  const working = busy || updateWorking(status);
  const off = !native || updateOff(status);
  const checksItself = preferences.autoCheckUpdates !== false;
  const progress = updateProgress(status);
  return (
    <>
      <SettingRow title="App updates" description="Signed updates are checked before installation.">
        <Button
          disabled={off || working || status.state === "loading"}
          onClick={() => void check()}
        >
          <RefreshCw size={15} />
          {status.state === "checking" ? "Checking…" : "Check for updates"}
        </Button>
      </SettingRow>
      <SettingRow
        title="Check automatically"
        description="Check when MoviBox starts and once a day."
      >
        <Toggle
          label="Check automatically for updates"
          checked={checksItself}
          disabled={off}
          onChange={(enabled) => preference("autoCheckUpdates", enabled)}
        />
      </SettingRow>
      <SettingRow
        title="Install automatically"
        description={worded(
          "A new version found when MoviBox starts is installed right then, which restarts MoviBox once. Downloads and monitors carry on afterwards. Turn this off to be asked first.",
          "A new version is downloaded on Wi-Fi and installed while the phone is not in use and nothing is downloading. Turn this off to be asked first.",
        )}
      >
        <Toggle
          label="Install updates automatically"
          checked={checksItself && preferences.autoInstallUpdates !== false}
          disabled={off || !checksItself}
          onChange={(enabled) => preference("autoInstallUpdates", enabled)}
        />
      </SettingRow>
      <Banner
        title={
          status.state === "ready"
            ? `Version ${status.version} is ready to install`
            : status.state === "available"
              ? `Version ${status.version} is available`
              : "Update status"
        }
      >
        <span role="status">{status.message}</span>
        {progress != null ? <p>{progress}% downloaded</p> : null}
      </Banner>
      {status.permission && (
        <Button
          onClick={() =>
            void backend("updates.allow").catch((cause: Error) => setError(cause.message))
          }
        >
          Allow in Android’s settings
        </Button>
      )}
      {updateOffered(status) && (
        <Button variant="primary" onClick={() => setConfirm(true)}>
          <Download size={15} />
          Review update
        </Button>
      )}
      {error && !confirm && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <Presence>
        {confirm && (
          <Modal
            size="form"
            title={`Install MoviBox ${status.version}?`}
            description={worded(
              "MoviBox saves a recovery backup, checks the update's signature, installs it and restarts. Downloads and monitors carry on after the restart.",
              "MoviBox checks the update's signature and hands it to Android. MoviBox closes while Android installs it: open it again afterwards. Your library and settings stay, and downloads carry on once MoviBox is open.",
            )}
            onClose={() => {
              if (!working) setConfirm(false);
            }}
            footer={
              <>
                <Button disabled={working} onClick={() => setConfirm(false)}>
                  Not now
                </Button>
                <Button
                  variant="primary"
                  disabled={working}
                  onClick={() => {
                    setBusy(true);
                    setError("");
                    void backend("updates.install", { version: status.version })
                      .catch((cause: Error) => setError(cause.message))
                      .finally(() => setBusy(false));
                  }}
                >
                  {working ? "Installing…" : worded("Install and restart", "Install now")}
                </Button>
              </>
            }
          >
            {status.notes && <p className="update-release-notes">{status.notes}</p>}
            <p role="status">{status.message}</p>
            {error && error !== status.message && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
          </Modal>
        )}
      </Presence>
    </>
  );
}
