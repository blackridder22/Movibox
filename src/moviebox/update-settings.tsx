import { useState } from "react";
import { Download, RefreshCw } from "./icons";
import { backend, native } from "./backend";
import { handheld, worded } from "./device";
import { preference, useSlice } from "./store";
import { Presence } from "./motion";
import { Banner, Button, Modal, SettingRow, Toggle } from "./ui";
import { useUpdateStatus } from "./update-live";
import { updateOff, updateProgress, updateWorking, type UpdateStatus } from "./update-status";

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
  const working = busy || updateWorking(status);
  const off = !native || updateOff(status);
  const checksItself = preferences.autoCheckUpdates !== false;
  const progress = updateProgress(status);
  return (
    <>
      {!handheld && (
        <>
          <SettingRow
            title="App updates"
            description="Signed updates are checked before installation."
          >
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
            description="A new version found when MoviBox starts is installed right then, which restarts MoviBox once. Downloads and monitors carry on afterwards. Turn this off to be asked first."
          >
            <Toggle
              label="Install updates automatically"
              checked={checksItself && preferences.autoInstallUpdates !== false}
              disabled={off || !checksItself}
              onChange={(enabled) => preference("autoInstallUpdates", enabled)}
            />
          </SettingRow>
        </>
      )}
      <Banner
        title={
          status.state === "available"
            ? `Version ${status.version} is available`
            : worded("Update status", "How MoviBox is updated")
        }
      >
        <span role="status">{status.message}</span>
        {progress != null ? <p>{progress}% downloaded</p> : null}
      </Banner>
      {status.state === "available" && (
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
            description="MoviBox saves a recovery backup, checks the update's signature, installs it and restarts. Downloads and monitors carry on after the restart."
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
                  {working ? "Installing…" : "Install and restart"}
                </Button>
              </>
            }
          >
            {status.notes && <p className="update-release-notes">{status.notes}</p>}
            <p role="status">{status.message}</p>
            {error && (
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
