import { useState } from "react";
import { native } from "./backend";
import { Activity, Check, ChevronRight, Plus } from "./icons";
import { ConnectWays, SignInCodeView, SignInStep, useSignInCode, type Way } from "./provider-code";
import { checkProvider, providers } from "./provider-connection";
import { navigate } from "./routing";
import { KeyRow } from "./stage";
import { notify, preference, runBackend, useSlice } from "./store";
import { Presence } from "./motion";
import { ActionGroup, Banner, Button, Choice, Field, Input, Modal, SettingRow } from "./ui";

export function ProviderAccounts() {
  const p = useSlice("preferences");
  const [connecting, setConnecting] = useState<string>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [way, setWay] = useState<Way>("code");
  const byCode = connecting === "torbox" && way === "code";
  const signIn = useSignInCode({
    active: byCode,
    autoStart: true,
    onConnected: () => {
      if (native) setMessage("Provider connected.");
      else notify("Preview only. Nothing was connected or stored.");
      setError("");
      setConnecting(undefined);
    },
  });
  const primary = p.defaultProvider === "realdebrid" ? "realdebrid" : "torbox";
  const action = async (type: string, provider: string) => {
    if (!native) {
      notify("Provider connections are available in the desktop app.");
      return;
    }
    setBusy(provider);
    setError("");
    setMessage("");
    try {
      if (type === "provider.test") await checkProvider(provider);
      else await runBackend(type, { provider, key });
      setMessage(
        type === "provider.test"
          ? "Connection verified."
          : type === "provider.connect"
            ? "Provider connected."
            : "Provider disconnected. Cloud files were kept.",
      );
      setConnecting(undefined);
      setKey("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="stack">
      <div className="settings-intro">
        <h2>Providers</h2>
        <p>Choose who prepares torrents and supplies download links.</p>
      </div>
      {providers.map((provider) => {
        const connected =
          p.providerAccounts?.[provider.id]?.connected ?? (provider.id === "torbox" && p.provider);
        return (
          <div className="settings-card provider-card" key={provider.id}>
            <div className="provider-card-top">
              <span className="provider-logo">{provider.mark}</span>
              <div className="provider-card-name">
                <strong>{provider.name}</strong>
                {!connected && <p className="muted">Not connected</p>}
              </div>
              {connected && (
                <span className="tag tag-primary">
                  <i className="dot" />
                  Connected
                </span>
              )}
              {connected && provider.id === primary && <span className="tag">Default</span>}
              <span className="spacer" />
              <ActionGroup>
                {connected && (
                  <Button
                    variant="ghost"
                    aria-label={`Test the ${provider.name} connection`}
                    disabled={!!busy}
                    busy={busy === provider.id}
                    onClick={() => void action("provider.test", provider.id)}
                  >
                    <Activity size={15} />
                    Test
                  </Button>
                )}
                <Button
                  variant={connected ? "ghost" : "secondary"}
                  disabled={!!busy}
                  onClick={() => {
                    setConnecting(provider.id);
                    setWay("code");
                    setError("");
                    setKey("");
                  }}
                >
                  {!connected && <Plus size={15} />}
                  {connected ? "Replace token" : "Connect"}
                </Button>
                {connected && (
                  <Button
                    variant="ghost"
                    disabled={!!busy}
                    onClick={() => void action("provider.disconnect", provider.id)}
                  >
                    Disconnect
                  </Button>
                )}
              </ActionGroup>
            </div>
            {connected && (
              <>
                <div className="facts provider-facts">
                  <div>
                    <span>Role</span>
                    <b>{provider.id === primary ? "Default provider" : "Fallback"}</b>
                  </div>
                  <div>
                    <span>Download slots</span>
                    <b>{parseInt(p.concurrency, 10) || 1} at once</b>
                  </div>
                  <div>
                    <span>
                      {provider.id === "realdebrid" ? "API token kept in" : "API key kept in"}
                    </span>
                    <b>OS credential store</b>
                  </div>
                </div>
                <KeyRow
                  icon={<Activity size={15} />}
                  trailing={<ChevronRight size={14} />}
                  label={`${provider.name} connection details`}
                  onClick={() => navigate("settings", "Providers", { provider: provider.id })}
                >
                  Connection details
                </KeyRow>
              </>
            )}
          </div>
        );
      })}
      <SettingRow
        title="Default provider"
        description="New downloads use this provider. Existing jobs keep their original account."
      >
        <Choice
          label="Default provider"
          value={p.defaultProvider === "realdebrid" ? "Real-Debrid" : "TorBox"}
          options={providers.map((v) => v.name)}
          onChange={(v) =>
            preference("defaultProvider", v === "Real-Debrid" ? "realdebrid" : "torbox")
          }
        />
      </SettingRow>
      <SettingRow
        title="Source preference"
        description="Real-Debrid availability is checked after submission; Cached only can exclude its torrent candidates."
      >
        <Choice
          label="Source preference"
          value={p.sourcePreference}
          options={["Cached first", "Cached only", "Best quality"]}
          onChange={(v) => preference("sourcePreference", v)}
        />
      </SettingRow>
      <Banner title="Cloud preparation is separate from local downloads">
        Preparing a torrent can download the full release in the provider cloud. MoviBox saves only
        the verified, selected video files locally. Disconnecting does not delete cloud files.
      </Banner>
      {message && (
        <Banner title="Provider status" tone="success">
          {message}
        </Banner>
      )}
      {error && !connecting && (
        <Banner title="Provider needs attention" tone="error">
          {error}
        </Banner>
      )}
      <p className="settings-saved">
        <Check size={14} />
        Changes save automatically
      </p>
      <Presence>
        {connecting && (
          <Modal
            key="provider-connect"
            title={`Connect ${providers.find((v) => v.id === connecting)?.name}`}
            onClose={() => {
              if (!busy) {
                setConnecting(undefined);
                setKey("");
              }
            }}
            footer={
              <>
                <Button
                  disabled={!!busy}
                  onClick={() => {
                    setConnecting(undefined);
                    setKey("");
                  }}
                >
                  Cancel
                </Button>
                {byCode ? (
                  <Button variant="primary" onClick={signIn.act}>
                    <SignInStep flow={signIn} />
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    disabled={!key.trim() || !!busy}
                    busy={!!busy}
                    onClick={() => void action("provider.connect", connecting)}
                  >
                    Verify and connect
                  </Button>
                )}
              </>
            }
          >
            <div className="stack">
              {connecting === "torbox" && (
                <ConnectWays
                  way={way}
                  onChange={(next) => {
                    if (busy) return;
                    setWay(next);
                    setError("");
                  }}
                />
              )}
              {byCode && <SignInCodeView flow={signIn} />}
              {!byCode && (
                <Field
                  label={connecting === "realdebrid" ? "Private API token" : "API key"}
                  hint="Stored in your OS credential store. Never included in logs or exports."
                >
                  <Input
                    type="password"
                    autoComplete="off"
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                </Field>
              )}
              {connecting === "realdebrid" && (
                <p className="muted">
                  Use your personal token from Real-Debrid’s API token page. This does not change
                  your existing TorBox downloads.
                </p>
              )}
              {error && (
                <Banner title="Connection failed" tone="error">
                  {error}
                </Banner>
              )}
            </div>
          </Modal>
        )}
      </Presence>
    </div>
  );
}
