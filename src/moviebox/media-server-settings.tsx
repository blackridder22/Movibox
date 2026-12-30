import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { backend, native, openExternal } from "./backend";
import { worded } from "./device";
import { ExternalLink, Plus, RefreshCw } from "./icons";
import {
  addressError,
  lastRefresh,
  mediaServer,
  mediaServers,
  previewConnection,
  type MediaServerKind,
  type MediaServerStatus,
} from "./media-server";
import { Presence } from "./motion";
import { notify } from "./store";
import {
  ActionGroup,
  Banner,
  Button,
  Confirm,
  Field,
  Input,
  Modal,
  SettingRow,
  Toggle,
} from "./ui";

const when = (at: number) =>
  new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export function MediaServerSettings() {
  const [status, setStatus] = useState<MediaServerStatus | null>(
    native ? null : { connected: false },
  );
  const [connecting, setConnecting] = useState<MediaServerKind>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    if (!native) return;
    void backend<MediaServerStatus>("mediaserver.status")
      .then(setStatus)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    if (!native) return;
    // Sent when a refresh that followed a download has ended.
    const listening = listen("movibox://media-server-changed", load);
    return () => void listening.then((stop) => stop()).catch(() => {});
  }, [load]);

  const run = async (action: string, input: object, preview: MediaServerStatus, done?: string) => {
    if (!native) {
      setStatus(preview);
      if (done) notify(`Preview only: ${done}`);
      return;
    }
    setBusy(action);
    setError("");
    try {
      setStatus(await backend<MediaServerStatus>(action, input));
      if (done) notify(done);
    } catch (e) {
      // A failed refresh is saved with the connection, which shows it below.
      if (action === "mediaserver.refresh") load();
      else setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const connected = status?.connected ? status : undefined;
  const current = connected && mediaServer(connected.kind);
  const shown = current ? [current] : status ? mediaServers : [];

  return (
    <div className="stack">
      <div className="settings-intro">
        <h2>Media server</h2>
        <p>Ask Plex or Jellyfin to look for new files after a download finishes.</p>
      </div>
      {!native && (
        <Banner title="Preview only">
          This browser is the UI preview. Connecting here shows a sample server; nothing is sent or
          saved.
        </Banner>
      )}
      {shown.map((server) => (
        <div className="settings-card provider-card" key={server.id}>
          <div className="provider-card-top">
            <span className="provider-logo">{server.mark}</span>
            <div className="provider-card-name">
              <strong>{connected?.name || server.name}</strong>
              <p className="muted">{connected ? server.name : "Not connected"}</p>
            </div>
            {connected && (
              <span className="tag tag-primary">
                <i className="dot" />
                {native ? "Connected" : "Preview only"}
              </span>
            )}
            <span className="spacer" />
            <ActionGroup>
              {connected && (
                <Button
                  variant="ghost"
                  disabled={!!busy}
                  busy={busy === "mediaserver.refresh"}
                  onClick={() =>
                    void run(
                      "mediaserver.refresh",
                      {},
                      { ...connected, lastRefreshAt: Date.now() },
                      `${server.name} was asked to refresh its library.`,
                    )
                  }
                >
                  <RefreshCw size={15} />
                  Refresh now
                </Button>
              )}
              <Button
                variant={connected ? "ghost" : "secondary"}
                aria-label={`${connected ? "Reconnect" : "Connect"} ${server.name}`}
                disabled={!!busy}
                onClick={() => setConnecting(server.id)}
              >
                {!connected && <Plus size={15} />}
                {connected ? "Reconnect" : "Connect"}
              </Button>
              {connected && (
                <Button
                  variant="ghost"
                  disabled={!!busy}
                  busy={busy === "mediaserver.disconnect"}
                  onClick={() => setConfirming(true)}
                >
                  Disconnect
                </Button>
              )}
            </ActionGroup>
          </div>
          {connected && (
            <div className="facts provider-facts">
              <div>
                <span>Address</span>
                <b style={{ overflowWrap: "anywhere" }}>{connected.url}</b>
              </div>
              <div>
                <span>Last refresh</span>
                <b>{lastRefresh(connected, when)}</b>
              </div>
              <div>
                <span>{server.secret} kept in</span>
                <b>OS credential store</b>
              </div>
            </div>
          )}
        </div>
      ))}
      {connected?.lastRefreshError && (
        <Banner title="The last refresh failed" tone="error">
          {connected.lastRefreshError}
        </Banner>
      )}
      {error && (
        <Banner title="Media server needs attention" tone="error">
          {error}
        </Banner>
      )}
      {connected && (
        <SettingRow
          title="Refresh after each download"
          description="Sent about 30 seconds after a download finishes. Downloads that finish close together share one refresh."
        >
          <Toggle
            label="Refresh after each download"
            checked={connected.enabled}
            disabled={!!busy}
            onChange={(enabled) =>
              void run("mediaserver.toggle", { enabled }, { ...connected, enabled })
            }
          />
        </SettingRow>
      )}
      <Banner
        title={worded(
          "Your server must already use this folder",
          "Your server cannot see this phone’s videos",
        )}
      >
        {worded(
          "MoviBox only asks for a scan. Add your MoviBox library folder to a Plex or Jellyfin library first, or new files will not appear there.",
          "MoviBox only asks for a scan. It saves videos on this phone, where your server cannot read them, so a scan does not add them.",
        )}
      </Banner>
      <p className="muted">
        MoviBox works with Plex and Jellyfin but is not affiliated with or endorsed by them.
      </p>
      <Presence>
        {connecting && (
          <ConnectServer
            key="media-server-connect"
            kind={connecting}
            address={connected?.url ?? ""}
            onConnected={(next) => {
              setStatus(next);
              setError("");
            }}
            onClose={() => setConnecting(undefined)}
          />
        )}
        {confirming && current && (
          <Confirm
            key="media-server-disconnect"
            title={`Disconnect ${current.name}?`}
            description={`MoviBox removes the saved ${current.secret} and stops asking for refreshes. Your files and ${current.name} libraries are kept.`}
            confirm="Disconnect"
            onConfirm={() =>
              void run(
                "mediaserver.disconnect",
                {},
                { connected: false },
                `${current.name} disconnected.`,
              )
            }
            onClose={() => setConfirming(false)}
          />
        )}
      </Presence>
    </div>
  );
}

function ConnectServer({
  kind,
  address,
  onConnected,
  onClose,
}: {
  kind: MediaServerKind;
  address: string;
  onConnected: (status: MediaServerStatus) => void;
  onClose: () => void;
}) {
  const server = mediaServer(kind);
  // On a phone, localhost is the phone itself and never the server.
  const example = worded(server.address, server.address.replace("localhost", "192.168.1.20"));
  const [url, setUrl] = useState(address);
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const close = () => {
    if (!busy) onClose();
  };
  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      onConnected(
        native
          ? await backend<MediaServerStatus>("mediaserver.connect", { kind, url, token })
          : previewConnection(kind),
      );
      notify(native ? `${server.name} connected.` : "Preview only: showing a sample server.");
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      size="form"
      title={`Connect ${server.name}`}
      description={
        native
          ? "MoviBox checks the connection before saving it."
          : "Preview only. What you type is not sent or saved."
      }
      onClose={close}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={busy || !url.trim() || !token.trim() || !!addressError(url)}
            onClick={() => void connect()}
          >
            Verify and connect
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field
          label="Server address"
          hint={worded(
            `For example ${server.address} when ${server.name} runs on this computer. Use https if the server is outside your own network.`,
            `For example ${example}, with the address of the computer ${server.name} runs on. Use https if the server is outside your own network.`,
          )}
          error={addressError(url)}
        >
          <Input
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder={example}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <Field
          label={server.secret}
          hint="Stored in your OS credential store and sent only to this address. Never included in logs or exports."
        >
          <Input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </Field>
        <p className="muted">{server.help}</p>
        {server.guide && (
          <Button
            onClick={() =>
              void openExternal(server.guide!).catch(() =>
                notify("The link could not open. Please try again."),
              )
            }
          >
            <ExternalLink size={15} /> How to find your {server.secret}
          </Button>
        )}
        {error && (
          <Banner title="Connection failed" tone="error">
            {error}
          </Banner>
        )}
      </div>
    </Modal>
  );
}
