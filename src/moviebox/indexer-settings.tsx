import { useState } from "react";
import { native } from "./backend";
import { worded } from "./device";
import { Presence } from "./motion";
import { healthLine, type SourceHealth } from "./source-setup";
import { notify, runBackend, useSlice } from "./store";
import { ActionGroup, Banner, Button, Confirm, Field, Input, Modal, Toggle } from "./ui";

/** The form that connects one Torznab indexer, as Prowlarr and Jackett offer them. */
export function IndexerDialog({ onClose, onDone }: { onClose: () => void; onDone?: () => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => {
    if (!busy) onClose();
  };
  const save = async () => {
    if (!native) {
      setError("Preview only. Indexers connect in the desktop app.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await runBackend("indexer.save", { name, url, key });
      notify(`${name.trim()} connected. MoviBox now searches it for downloads.`);
      onClose();
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Add Prowlarr or Jackett"
      description="Each indexer there has its own Torznab address. Copy it, and the app's API key, from Prowlarr or Jackett."
      onClose={close}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={busy || !name.trim() || !url.trim()}
            onClick={() => void save()}
          >
            Check and connect
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="My indexer" />
        </Field>
        <Field
          label="Torznab address"
          hint={worded(
            "For example http://localhost:9696/1/api. The API key goes in the field below, not in the address.",
            "For example http://192.168.1.20:9696/1/api, with the address of the computer Prowlarr or Jackett runs on. The API key goes in the field below, not in the address.",
          )}
        >
          <Input
            value={url}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={worded("http://localhost:9696/1/api", "http://192.168.1.20:9696/1/api")}
          />
        </Field>
        <Field
          label="API key"
          hint="Kept in your system's credential store, out of logs and exports."
        >
          <Input
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </Field>
        {error && (
          <Banner title="Could not connect" tone="error">
            {error}
          </Banner>
        )}
      </div>
    </Modal>
  );
}

/** One card per connected indexer: whether it is searched, how its last search went, its controls. */
export function IndexerCards({ health }: { health?: Map<string, SourceHealth> }) {
  const indexers = useSlice("indexers") ?? [];
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [remove, setRemove] = useState<string>();
  const action = async (type: string, input: unknown, id: string) => {
    setBusy(id);
    setError("");
    try {
      await runBackend(type, input);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  };
  return (
    <>
      {error && (
        <Banner title="This indexer needs attention" tone="error">
          {error}
        </Banner>
      )}
      {indexers.map((indexer) => {
        const state = healthLine(health?.get(indexer.id));
        const open = !!indexer.capabilities?.public;
        return (
          <div className="settings-card" key={indexer.id}>
            <div className="row">
              <div className="spacer">
                <strong>{indexer.name}</strong>
                <p>
                  {open
                    ? "Public search · no account needed"
                    : `Indexer · ${indexer.origin} · ${indexer.hasKey ? "API key saved" : "no API key"}`}
                </p>
              </div>
              <span className={`tag ${indexer.enabled ? "tag-primary" : ""}`}>
                {indexer.enabled ? "Searched for downloads" : "Off"}
              </span>
            </div>
            <div className="source-card-footer">
              {health && indexer.enabled ? (
                <small className={`source-health ${state.tone}`}>{state.text}</small>
              ) : (
                <small />
              )}
              <ActionGroup>
                {!open && (
                  <Button
                    busy={busy === indexer.id}
                    disabled={!!busy}
                    onClick={async () => {
                      if (await action("indexer.test", { id: indexer.id }, indexer.id))
                        notify(`${indexer.name} answered. It is ready to search.`);
                    }}
                  >
                    Test connection
                  </Button>
                )}
                <Button disabled={!!busy} onClick={() => setRemove(indexer.id)}>
                  Remove
                </Button>
                <Toggle
                  label={`Search ${indexer.name}`}
                  checked={indexer.enabled}
                  onChange={(enabled) => {
                    void action("indexer.toggle", { id: indexer.id, enabled }, indexer.id);
                  }}
                />
              </ActionGroup>
            </div>
          </div>
        );
      })}
      <Presence>
        {remove && (
          <Confirm
            key="remove-indexer"
            title="Remove this indexer?"
            description="Its saved API key is removed too. Your downloads and add-ons are kept."
            confirm="Remove indexer"
            onClose={() => setRemove(undefined)}
            onConfirm={() => void action("indexer.remove", { id: remove }, remove)}
          />
        )}
      </Presence>
    </>
  );
}
