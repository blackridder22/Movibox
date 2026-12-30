import { useCallback, useEffect, useState } from "react";
import { backend, native, openExternal } from "./backend";
import { ExternalLink } from "./icons";
import { Presence } from "./motion";
import { notify, preference, refreshBackend, runBackend, useSlice } from "./store";
import { loadWatchlist, type Watchlist } from "./trakt-lists";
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

const createAppUrl = "https://app.trakt.tv/settings/apps/api/new";

type Status = { connected: boolean; builtIn: boolean; savedApp: boolean; outbox: number };
type DeviceCode = {
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
};
type Poll = {
  state: "pending" | "connected" | "expired" | "denied" | "slow_down" | "error";
  message?: string;
};
type Imported = { movies: number; episodes: number; skipped: number };

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const openLink = (url: string) =>
  void openExternal(url).catch(() => notify("The link could not open. Please try again."));

function importSummary({ movies, episodes, skipped }: Imported) {
  const added =
    movies || episodes
      ? `Imported ${plural(movies, "movie")} and ${plural(episodes, "episode")} from Trakt.`
      : "Your watched history is already up to date.";
  return skipped ? `${added} ${plural(skipped, "title")} without an IMDb ID skipped.` : added;
}

function watchlistSummary({ total, more, skipped }: Watchlist) {
  const found = total
    ? `Watchlist updated: ${more ? "more than " : ""}${plural(total, "title")}.`
    : "Your Trakt watchlist has no movies or series to show.";
  return skipped
    ? `${found} ${plural(skipped, "title")} without a usable IMDb or TMDB ID left out.`
    : found;
}

export function TraktSettings() {
  const p = useSlice("preferences");
  const [status, setStatus] = useState<Status | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState("");
  const connected = !!p.traktConnected;
  const waiting = status?.outbox ?? 0;

  const loadStatus = useCallback(() => {
    if (!native) return;
    void backend<Status>("trakt.status")
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);
  useEffect(loadStatus, [connected, loadStatus]);

  const run = async (action: string, done?: (result: unknown) => void) => {
    setBusy(action);
    try {
      done?.(await runBackend(action));
    } catch {
      // runBackend already reported the failure.
    } finally {
      setBusy("");
      loadStatus();
    }
  };
  const disconnect = () => void run("trakt.disconnect");
  const refreshWatchlist = async () => {
    setBusy("trakt.watchlist");
    try {
      notify(watchlistSummary(await loadWatchlist(p.traktUser ?? "", true)));
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="stack">
      <div className="settings-intro">
        <h2>Trakt</h2>
        <p>Keep your Trakt watched history in step with MoviBox.</p>
      </div>
      <div className="settings-card">
        <div className="row">
          <span className="provider-logo">T</span>
          <div className="spacer">
            <strong>Trakt</strong>
            <p className={connected ? "success" : "muted"}>
              {connected
                ? p.traktUser
                  ? `Connected as ${p.traktUser}`
                  : "Connected"
                : "Not connected"}
            </p>
          </div>
          <ActionGroup>
            {connected ? (
              <Button
                busy={busy === "trakt.disconnect"}
                disabled={!!busy}
                onClick={() => (waiting ? setConfirming(true) : disconnect())}
              >
                Disconnect
              </Button>
            ) : (
              <Button disabled={!native} onClick={() => setConnecting(true)}>
                Connect
              </Button>
            )}
          </ActionGroup>
        </div>
      </div>
      {!native && (
        <Banner title="Available in the desktop app">
          This browser is the UI preview. Open the desktop app to connect Trakt.
        </Banner>
      )}
      <SettingRow
        title="Send watched changes to Trakt"
        description="Marking a movie or episode watched or unwatched here updates your Trakt history."
      >
        <Toggle
          label="Send watched changes to Trakt"
          checked={p.traktSync !== false}
          onChange={(value) => preference("traktSync", value)}
        />
      </SettingRow>
      {waiting > 0 && (
        <SettingRow
          title={`${plural(waiting, "change")} waiting`}
          description={
            connected
              ? "MoviBox retries these the next time you mark something watched."
              : "These are sent once you reconnect Trakt."
          }
        >
          <Button
            busy={busy === "trakt.sync"}
            disabled={!connected || !!busy}
            onClick={() =>
              void run("trakt.sync", (result) => {
                const left = (result as { outbox: number }).outbox;
                notify(
                  left
                    ? `${plural(left, "change")} could not be sent yet.`
                    : "Trakt is up to date.",
                );
              })
            }
          >
            Send now
          </Button>
        </SettingRow>
      )}
      <SettingRow
        title="Import watched history"
        description="Adds what you watched on Trakt. Nothing already marked here is changed or removed."
      >
        <Button
          busy={busy === "trakt.import"}
          disabled={!connected || !!busy}
          onClick={() =>
            void run("trakt.import", (result) => notify(importSummary(result as Imported)))
          }
        >
          Import watched history
        </Button>
      </SettingRow>
      <SettingRow
        title="Watchlist"
        description="Your Trakt watchlist is shown on Discover. MoviBox keeps it for ten minutes before asking Trakt again."
      >
        <Button
          busy={busy === "trakt.watchlist"}
          disabled={!connected || !!busy}
          onClick={() => void refreshWatchlist()}
        >
          Refresh watchlist
        </Button>
      </SettingRow>
      <p className="muted">MoviBox uses Trakt but is not endorsed or certified by Trakt.</p>
      <Presence>
        {connecting && (
          <ConnectTrakt
            key="trakt-connect"
            builtIn={!!status?.builtIn}
            savedApp={!!status?.savedApp}
            onClose={() => setConnecting(false)}
          />
        )}
        {confirming && (
          <Confirm
            key="trakt-disconnect"
            title="Disconnect Trakt?"
            description={`${plural(waiting, "change")} not yet sent to Trakt will be discarded. Your watched history here is kept.`}
            confirm="Disconnect"
            onConfirm={disconnect}
            onClose={() => setConfirming(false)}
          />
        )}
      </Presence>
    </div>
  );
}

function ConnectTrakt({
  builtIn,
  savedApp,
  onClose,
}: {
  builtIn: boolean;
  savedApp: boolean;
  onClose: () => void;
}) {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!code) return;
    let disposed = false;
    let interval = code.interval;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => void poll(), interval * 1000);
    };
    const poll = async () => {
      let result: Poll;
      try {
        result = await backend<Poll>("trakt.device.poll");
      } catch (e) {
        result = { state: "error", message: (e as Error).message };
      }
      if (disposed) return;
      if (result.state === "pending" || result.state === "slow_down") {
        if (result.state === "slow_down") interval = Math.min(interval + 5, 30);
        setHint(result.message ?? "");
        schedule();
      } else if (result.state === "connected") {
        await refreshBackend(true).catch(() => {});
        if (disposed) return;
        notify("Trakt connected.");
        onClose();
      } else {
        setCode(null);
        setError(result.message || "Trakt could not finish the sign-in. Start again.");
      }
    };
    schedule();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
    // The parent re-renders on every snapshot; only a new code may restart polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const start = async () => {
    setBusy(true);
    setError("");
    setHint("");
    try {
      setCode(await backend<DeviceCode>("trakt.device.start", { clientId, clientSecret }));
      setClientSecret("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      size="form"
      title="Connect Trakt"
      description={
        code
          ? "Open Trakt, sign in, and enter this code."
          : builtIn
            ? "MoviBox gives you a code to enter on the Trakt website."
            : "Use the Client ID from your own Trakt app."
      }
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {code ? (
            <Button variant="primary" onClick={() => openLink(code.verificationUrl)}>
              <ExternalLink size={15} /> Open Trakt
            </Button>
          ) : (
            <Button
              variant="primary"
              busy={busy}
              disabled={!native || !(builtIn || savedApp || clientId.trim())}
              onClick={() => void start()}
            >
              Get code
            </Button>
          )}
        </>
      }
    >
      {code ? (
        <div className="stack">
          <div className="device-code mono">{code.userCode}</div>
          <p className="muted" role="status">
            {hint ||
              `Waiting for you to approve at ${code.verificationUrl}. The code lasts ${plural(Math.round(code.expiresIn / 60), "minute")}.`}
          </p>
        </div>
      ) : (
        !builtIn && (
          <div className="stack">
            <Banner title="Create a Trakt app first">
              Name it anything and use urn:ietf:wg:oauth:2.0:oob as the redirect URI.
            </Banner>
            <Button onClick={() => openLink(createAppUrl)}>
              <ExternalLink size={15} /> Create a Trakt app
            </Button>
            <Field
              label="Client ID"
              hint={savedApp ? "Leave empty to use the app you connected before." : undefined}
            >
              <Input
                autoComplete="off"
                spellCheck={false}
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
            </Field>
            <Field
              label="Client Secret (optional)"
              hint="Only if Trakt gave your app one. Stored in the OS credential store, never in browser settings."
            >
              <Input
                type="password"
                autoComplete="off"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
              />
            </Field>
          </div>
        )
      )}
      {error && (
        <Banner title="Connection failed" tone="error">
          {error}
        </Banner>
      )}
    </Modal>
  );
}
