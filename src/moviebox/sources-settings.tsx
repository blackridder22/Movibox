import "./sources-settings.css";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { backend, native, openExternal } from "./backend";
import { demoSourceHealth } from "./demo-sources";
import { Plus, RefreshCw } from "./icons";
import { IndexerCards, IndexerDialog } from "./indexer-settings";
import { Presence } from "./motion";
import {
  addonLink,
  addonRole,
  healthLine,
  linkNote,
  previewAddons,
  sourceSetup,
  type SourceHealth,
} from "./source-setup";
import { demoHandoff, notify, preference, runBackend, updateDemo, useSlice } from "./store";
import {
  ActionGroup,
  Actions,
  Banner,
  Button,
  Choice,
  Confirm,
  Field,
  Input,
  Modal,
  SettingRow,
  Toggle,
} from "./ui";

const needsSetup = /^This add-on must be set up/;
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/**
 * The form that adds a stream add-on from its link, or points an add-on at a new link. The
 * desktop app asks the add-on what it offers before anything is saved.
 */
export function AddSource({
  onDone,
  secondaryActions,
  replace,
  quiet = false,
}: {
  onDone: () => void;
  secondaryActions?: ReactNode;
  /** The add-on whose link is being replaced. */
  replace?: { id: string; name: string };
  /** Adding is optional here, so the button does not compete with the main one. */
  quiet?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const link = addonLink(url);
    if ("error" in link) {
      setError(link.error);
      return;
    }
    if (native) {
      setBusy(true);
      setError("");
      try {
        const added = (await runBackend(
          replace ? "addon.replace" : "addon.add",
          replace ? { id: replace.id, url } : { url },
        )) as { name?: string; downloads?: boolean } | null;
        const name = added?.name || "The add-on";
        setUrl("");
        onDone();
        notify(
          added?.downloads === false
            ? `${name} ${replace ? "updated" : "added"}. It lists titles but does not find downloads, so add another source for those.`
            : `${name} ${replace ? "updated" : "added"}. MoviBox now searches it for downloads.`,
        );
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    window.setTimeout(() => {
      const address = new URL(link.url);
      updateDemo((s) => ({
        ...s,
        preferences: {
          ...s.preferences,
          addons: replace
            ? s.preferences.addons.map((a) =>
                a.id === replace.id ? { ...a, url: address.origin } : a,
              )
            : [
                ...s.preferences.addons,
                {
                  id: crypto.randomUUID(),
                  name: `Demo add-on · ${address.hostname}`,
                  url: address.origin,
                  enabled: true,
                  capabilities: ["stream"],
                },
              ],
        },
      }));
      setUrl("");
      setBusy(false);
      onDone();
      notify("Demo add-on saved. Preview only: nothing was contacted and the link was not kept.");
    }, 400);
  };
  const setupPage = () => {
    const link = addonLink(url);
    if ("error" in link) return;
    const page = new URL(link.url);
    page.pathname = page.pathname.replace(/manifest\.json$/, "configure");
    void openExternal(page.toString()).catch(() => notify("The setup page could not open."));
  };
  return (
    <div className="stack">
      <Field
        label="Add-on link"
        hint={
          native
            ? "Paste the add-on's install link. It ends in manifest.json; a stremio:// link works too."
            : "Preview only. Use https://example.com/manifest.json; nothing is contacted."
        }
        error={error}
      >
        <Input
          value={url}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://…/manifest.json"
          onChange={(e) => {
            setUrl(e.target.value);
            setError("");
          }}
        />
      </Field>
      {needsSetup.test(error) && (
        <ActionGroup align="start">
          <Button onClick={setupPage}>Open its setup page</Button>
        </ActionGroup>
      )}
      <Banner title="Checked before it is saved">
        MoviBox asks the add-on what it offers. Only add-ons that find downloads are searched for
        releases. A link can hold your own account key, so MoviBox keeps such a link in your system
        keychain and only ever shows its host.
      </Banner>
      <ActionGroup>
        {secondaryActions}
        <Button
          variant={quiet ? "secondary" : "primary"}
          busy={busy}
          disabled={!url.trim()}
          onClick={() => void submit()}
        >
          <Plus size={15} />
          {replace ? "Check and replace" : "Check and add"}
        </Button>
      </ActionGroup>
    </div>
  );
}

/** How each source did in its last search. A failed request reads as "no information". */
function useSourceHealth(addons: { id: string; name: string; enabled: boolean }[]) {
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ revision: number; health?: SourceHealth[] }>();
  useEffect(() => {
    if (!native) return;
    let stale = false;
    const receive = (health?: SourceHealth[]) => {
      if (!stale) setLoaded({ revision, health });
    };
    void backend<SourceHealth[]>("sources.health")
      .then((health) => receive(Array.isArray(health) ? health : undefined))
      .catch(() => receive());
    return () => {
      stale = true;
    };
  }, [revision]);
  const [opened] = useState(Date.now);
  const health = native ? loaded?.health : demoSourceHealth(addons, opened);
  return {
    health: useMemo(() => health && new Map(health.map((item) => [item.id, item])), [health]),
    loading: native && loaded?.revision !== revision,
    refresh: () => setRevision((value) => value + 1),
  };
}

export function SourcesSettings() {
  const p = useSlice("preferences");
  const indexers = useSlice("indexers") ?? [];
  const [add, setAdd] = useState(false);
  const [indexer, setIndexer] = useState(false);
  const [replace, setReplace] = useState<{ id: string; name: string }>();
  const [remove, setRemove] = useState<string | null>(null);
  const [catalogs, setCatalogs] = useState(false);
  const addons = native ? p.addons : previewAddons(p.addons);
  const setup = sourceSetup({ addons }, indexers);
  const { health, loading, refresh } = useSourceHealth(p.addons);
  const configure = (id: string) =>
    native
      ? void runBackend("addon.configure", { id }).catch(() => {})
      : demoHandoff("Open the add-on's setup page");
  const move = (from: number, to: number) => {
    const next = [...p.addons];
    [next[from], next[to]] = [next[to]!, next[from]!];
    preference("addons", next);
  };
  return (
    <>
      <div className="settings-intro">
        <h2>Sources & add-ons</h2>
        <p>
          Deadeye, the search engine built into MoviBox, searches the add-ons and indexers you add
          here. Your debrid account downloads what they find; it does not search.
        </p>
      </div>
      {setup !== "ready" && (
        <Banner
          title={setup === "none" ? "No source set up" : "Your add-ons have not been checked yet"}
          tone="warning"
        >
          {setup === "none"
            ? "Nothing here finds downloads yet, so searches and monitors find nothing. Add a stream add-on, or connect Prowlarr or Jackett."
            : "MoviBox learns what an add-on offers the first time it is used. Open a title in Discover, or add a source you know finds downloads."}
        </Banner>
      )}
      <div className="row sources-head">
        <h3 className="spacer">Where MoviBox searches</h3>
        {native && (
          <Button variant="ghost" busy={loading} onClick={refresh}>
            <RefreshCw size={14} />
            Refresh
          </Button>
        )}
      </div>
      <div className="source-cards">
        <IndexerCards health={health} />
        {addons.map((addon, i) => {
          const role = addonRole(addon);
          const link = linkNote(addon.link);
          const searched = addon.enabled && role.downloads && !link.problem;
          const state = healthLine(health?.get(addon.id));
          return (
            <div className="settings-card" key={addon.id}>
              <div className="row">
                <div className="spacer">
                  <strong>{addon.name}</strong>
                  <p title={link.hint || undefined}>
                    {["Add-on", host(addon.url), link.place].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <span
                  className={`tag ${link.problem ? "tag-warning" : searched ? "tag-primary" : ""}`}
                >
                  {!addon.enabled
                    ? "Off"
                    : link.problem
                      ? "Link needed"
                      : role.downloads
                        ? "Searched for downloads"
                        : role.downloads === false
                          ? "Not searched for downloads"
                          : "Not checked yet"}
                </span>
              </div>
              <div className="source-card-footer">
                {link.problem ? (
                  <small className="source-health failed">{link.problem}</small>
                ) : searched && health ? (
                  <small className={`source-health ${state.tone}`}>{state.text}</small>
                ) : (
                  <small>{role.label}</small>
                )}
                <ActionGroup>
                  <Toggle
                    label={`Use ${addon.name}`}
                    checked={addon.enabled}
                    onChange={(enabled) =>
                      preference(
                        "addons",
                        p.addons.map((a) => (a.id === addon.id ? { ...a, enabled } : a)),
                      )
                    }
                  />
                  <Actions
                    label={`Manage ${addon.name}`}
                    items={[
                      ...(addon.id === "cinemeta"
                        ? []
                        : [
                            { label: "Open its setup page", run: () => configure(addon.id) },
                            { label: "Replace link", run: () => setReplace(addon) },
                          ]),
                      { label: "Move up", disabled: i === 0, run: () => move(i, i - 1) },
                      { label: "Remove add-on", run: () => setRemove(addon.id), danger: true },
                    ]}
                  />
                </ActionGroup>
              </div>
            </div>
          );
        })}
      </div>
      <ActionGroup align="start">
        <Button variant="primary" onClick={() => setAdd(true)}>
          <Plus size={15} />
          Add an add-on
        </Button>
        <Button onClick={() => setIndexer(true)}>
          <Plus size={15} />
          Add Prowlarr or Jackett
        </Button>
      </ActionGroup>
      {native && !indexers.some((item) => item.id === "knaben") && (
        <SettingRow
          title="Public search"
          description="Optional, and off until you turn it on. Deadeye then also asks Knaben, a public torrent search site that needs no account. What it finds varies."
        >
          <Button onClick={() => void runBackend("indexer.public", {}).catch(() => {})}>
            Turn on
          </Button>
        </SettingRow>
      )}
      <SettingRow
        title="Source timeout"
        description="How long MoviBox waits for each add-on or indexer before it moves on without it."
      >
        <Choice
          label="Source timeout"
          value={p.sourceTimeout}
          options={["10 seconds", "20 seconds", "30 seconds", "60 seconds"]}
          onChange={(value) => preference("sourceTimeout", value)}
        />
      </SettingRow>
      <SettingRow title="Catalog order" description="Arrange the catalogs shown in Discover.">
        <Button onClick={() => setCatalogs(true)}>Manage catalogs</Button>
      </SettingRow>
      <Presence>
        {catalogs && (
          <Modal
            key="Modal"
            title="Catalog order"
            description="Use the arrows to arrange your enabled catalogs."
            onClose={() => setCatalogs(false)}
          >
            <div className="catalog-order-list">
              {p.addons.map((addon, i) => (
                <div className="source-card-footer" key={addon.id}>
                  <span>{addon.name}</span>
                  <ActionGroup>
                    <Button
                      disabled={i === 0}
                      aria-label={`Move ${addon.name} up`}
                      onClick={() => move(i, i - 1)}
                    >
                      Move up
                    </Button>
                    <Button
                      disabled={i === p.addons.length - 1}
                      aria-label={`Move ${addon.name} down`}
                      onClick={() => move(i, i + 1)}
                    >
                      Move down
                    </Button>
                  </ActionGroup>
                </div>
              ))}
            </div>
          </Modal>
        )}
      </Presence>
      <Presence>
        {add && (
          <Modal
            key="Modal"
            title="Add a stream add-on"
            description="A stream add-on finds the releases your debrid account then downloads."
            onClose={() => setAdd(false)}
          >
            <AddSource
              onDone={() => {
                setAdd(false);
                refresh();
              }}
              secondaryActions={<Button onClick={() => setAdd(false)}>Cancel</Button>}
            />
          </Modal>
        )}
      </Presence>
      <Presence>
        {replace && (
          <Modal
            key="Replace"
            title={`Replace the link of ${replace.name}`}
            description="Use this after you changed the add-on's settings on its own page. It keeps its place and stays on or off."
            onClose={() => setReplace(undefined)}
          >
            <AddSource
              replace={replace}
              onDone={() => {
                setReplace(undefined);
                refresh();
              }}
              secondaryActions={<Button onClick={() => setReplace(undefined)}>Cancel</Button>}
            />
          </Modal>
        )}
      </Presence>
      <Presence>
        {indexer && (
          <IndexerDialog key="Indexer" onClose={() => setIndexer(false)} onDone={refresh} />
        )}
      </Presence>
      <Presence>
        {remove && (
          <Confirm
            key="Confirm"
            title="Remove this add-on?"
            description="MoviBox stops asking it for titles and downloads. Your downloads are kept."
            confirm="Remove add-on"
            onClose={() => setRemove(null)}
            onConfirm={() =>
              preference(
                "addons",
                p.addons.filter((a) => a.id !== remove),
              )
            }
          />
        )}
      </Presence>
    </>
  );
}
