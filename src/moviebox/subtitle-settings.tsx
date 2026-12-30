import "./subtitles.css";
import { useEffect, useState } from "react";
import { backend, native } from "./backend";
import { worded } from "./device";
import { Presence } from "./motion";
import { navigate } from "./routing";
import { preference, refreshBackend, useSlice } from "./store";
import {
  accountSummary,
  subtitleLanguages,
  subtitleSetup,
  type SubtitleAccount,
} from "./subtitle-search";
import { ActionGroup, Banner, Button, Choice, Field, Input, Modal, SettingRow, Toggle } from "./ui";

const hearingChoices: [value: "avoid" | "allow" | "prefer", label: string][] = [
  ["avoid", "Avoid when another exists"],
  ["allow", "No preference"],
  ["prefer", "Prefer them"],
];

const when = (time: number) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(time);

/** Settings for subtitles: when to look, in which language, where, and the account's real state. */
export function SubtitleSettings() {
  const preferences = useSlice("preferences");
  const connected = !!preferences.subtitlesAccount?.connected;
  const [status, setStatus] = useState<SubtitleAccount | null>(null);
  // A new object reads the account again; with `check` the service itself is asked.
  const [round, setRound] = useState({ check: false });
  const [settled, setSettled] = useState<{ round: typeof round; problem: string } | null>(null);
  const [failure, setFailure] = useState("");
  const [connecting, setConnecting] = useState(false);
  const setup = subtitleSetup(preferences);
  const checking = native && round.check && settled?.round !== round;
  const problem = failure || (settled?.round === round ? settled.problem : "");

  useEffect(() => {
    if (!native) return;
    let live = true;
    (backend("subtitles.status", { check: round.check }) as Promise<SubtitleAccount>).then(
      (next) => {
        if (!live) return;
        setStatus(next);
        setSettled({ round, problem: "" });
      },
      (refused: Error) => {
        if (live) setSettled({ round, problem: refused.message });
      },
    );
    return () => {
      live = false;
    };
  }, [round]);

  const disconnect = async () => {
    setFailure("");
    try {
      await backend("subtitles.disconnect");
      await refreshBackend(true);
      setRound({ check: false });
    } catch (refused) {
      setFailure((refused as Error).message);
    }
  };

  // Until the desktop app has answered, and in the preview, only what the settings say is known.
  const account: SubtitleAccount =
    status ?? (connected ? { state: "connected" } : { state: "disconnected" });
  const summary = accountSummary(account, account.limitUntil ? when(account.limitUntil) : "");
  const hearing =
    hearingChoices.find(([value]) => value === preferences.subtitleHearingImpaired) ??
    hearingChoices[0]!;
  return (
    <div className="stack">
      <div className="settings-intro">
        <h2>Subtitles</h2>
        <p>
          Subtitle files saved beside finished videos. A missing subtitle never stops a download.
        </p>
      </div>
      {!setup.ready && (
        <Banner tone="warning" title="No subtitle source is connected">
          <p>
            MoviBox has nowhere to look for subtitles yet. Connect your OpenSubtitles account below,
            or add an add-on that offers subtitles.
          </p>
          <ActionGroup align="start">
            <Button onClick={() => navigate("settings", "Sources & add-ons")}>
              Open Sources & add-ons
            </Button>
          </ActionGroup>
        </Banner>
      )}
      <SettingRow
        title="Find subtitles automatically"
        description="After each finished download, MoviBox looks for a subtitle in your language and saves the best match beside the video. A subtitle that is already there is kept."
      >
        <Toggle
          label="Find subtitles automatically"
          checked={!!preferences.subtitlesEnabled}
          onChange={(value) => preference("subtitlesEnabled", value)}
        />
      </SettingRow>
      <SettingRow
        title="Preferred language"
        description="Find subtitles starts on this language too."
      >
        <Choice
          label="Subtitle language"
          value={preferences.subtitleLanguage ?? "English"}
          options={subtitleLanguages}
          onChange={(value) => preference("subtitleLanguage", value)}
        />
      </SettingRow>
      <SettingRow
        title="Subtitles for the hearing impaired"
        description="These also describe sounds and name who is speaking."
      >
        <Choice
          label="Subtitles for the hearing impaired"
          value={hearing[1]}
          options={hearingChoices.map(([, label]) => label)}
          onChange={(label) =>
            preference(
              "subtitleHearingImpaired",
              hearingChoices.find(([, known]) => known === label)?.[0] ?? "avoid",
            )
          }
        />
      </SettingRow>
      <SettingRow
        title="Use subtitle add-ons"
        description={
          setup.addons.length
            ? `Also asks your add-ons that offer subtitles: ${setup.addons.join(", ")}.`
            : preferences.subtitleAddons === false
              ? "Your installed add-ons are not asked for subtitles."
              : "Also asks your add-ons that offer subtitles. None of the installed ones does."
        }
      >
        <Toggle
          label="Use subtitle add-ons"
          checked={preferences.subtitleAddons !== false}
          onChange={(value) => preference("subtitleAddons", value)}
        />
      </SettingRow>
      <SettingRow
        title="Only save subtitles confirmed for the exact file"
        description="Automatic searches then save a subtitle only when it was made for the same file or the same release. The others stay available in Find subtitles."
      >
        <Toggle
          label="Only save subtitles confirmed for the exact file"
          checked={!!preferences.subtitleExactOnly}
          onChange={(value) => preference("subtitleExactOnly", value)}
        />
      </SettingRow>
      <div className="settings-card">
        <div className="row" style={{ flexWrap: "wrap" }}>
          <div className="spacer subtitle-account-state" style={{ minWidth: 200 }}>
            <h3>OpenSubtitles</h3>
            <p role="status">
              <span
                className={
                  summary.tone === "success"
                    ? "success"
                    : summary.tone === "info"
                      ? undefined
                      : "warning"
                }
              >
                {summary.label}.
              </span>{" "}
              {summary.detail}
            </p>
            {account.renews && (
              <p>
                Your password is kept in the system keychain, so MoviBox can sign in again when the
                session runs out.
              </p>
            )}
            {!!account.checkedAt && <p>Last checked {when(account.checkedAt)}.</p>}
          </div>
          <ActionGroup>
            {connected && (
              <Button
                disabled={!native || checking}
                busy={checking}
                onClick={() => {
                  setFailure("");
                  setRound({ check: true });
                }}
              >
                Check now
              </Button>
            )}
            <Button onClick={() => setConnecting(true)}>
              {connected ? "Connect again" : "Connect"}
            </Button>
            {connected && (
              <Button disabled={!native} onClick={() => void disconnect()}>
                Disconnect
              </Button>
            )}
          </ActionGroup>
        </div>
        {problem && (
          <p role="alert" className="warning">
            {problem}
          </p>
        )}
      </div>
      {account.embeddedTracks === false && (
        <Banner title="Subtitles inside a video cannot be checked">
          {worded(
            "MoviBox uses ffprobe to see whether a video already has subtitles in your language, and it is not installed on this computer. Without it MoviBox always looks for a separate subtitle file. Install FFmpeg, which includes ffprobe, then restart MoviBox.",
            "On a phone, MoviBox cannot see whether a video already has subtitles in your language, so it always looks for a separate subtitle file.",
          )}
        </Banner>
      )}
      <Presence>
        {connecting && (
          <ConnectDialog
            key="subtitles-connect"
            onClose={() => setConnecting(false)}
            onConnected={(next) => {
              setStatus(next);
              setFailure("");
              setRound({ check: false });
            }}
          />
        )}
      </Presence>
    </div>
  );
}

function ConnectDialog({
  onClose,
  onConnected,
}: {
  onClose: () => void;
  onConnected: (status: SubtitleAccount) => void;
}) {
  const [key, setKey] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      onConnected(
        (await backend("subtitles.connect", { key, username, password })) as SubtitleAccount,
      );
      await refreshBackend(true);
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Connect OpenSubtitles"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !key.trim() || !native}
            busy={busy}
            onClick={() => void connect()}
          >
            Verify and connect
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field
          label="OpenSubtitles API key"
          hint="You create this key in your account on the OpenSubtitles website."
        >
          <Input
            type="password"
            autoComplete="off"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
        </Field>
        <Field label="Username (optional)">
          <Input
            autoComplete="off"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </Field>
        <Field
          label="Password (optional)"
          hint="Sign in to use your account’s daily download allowance. Your password is kept in the system keychain, so MoviBox can sign in again when the session runs out."
        >
          <Input
            type="password"
            autoComplete="off"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        {!native && (
          <Banner title="Preview only">Accounts are connected in the desktop app.</Banner>
        )}
        {error && (
          <Banner title="Connection failed" tone="error">
            <p role="alert">{error}</p>
          </Banner>
        )}
      </div>
    </Modal>
  );
}
