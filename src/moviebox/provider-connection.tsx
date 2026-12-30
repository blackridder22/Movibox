import { useState, useSyncExternalStore } from "react";
import { native, openExternal } from "./backend";
import { Activity, ExternalLink, Warning } from "./icons";
import { Facts, InspectorHead, PickList, SectionHead } from "./stage";
import { notify, runBackend, useSlice } from "./store";
import { Button, IconButton } from "./ui";
import type { Job } from "./types";

export const providers = [
  { id: "torbox", name: "TorBox", mark: "TB", site: "https://torbox.app" },
  { id: "realdebrid", name: "Real-Debrid", mark: "RD", site: "https://real-debrid.com" },
];

type Check = { at: number; ms: number; ok: boolean; message: string };
// How each provider's last check went. Kept for this run of the app only.
let checks: Record<string, Check> = {};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function useProviderChecks() {
  return useSyncExternalStore(subscribe, () => checks);
}

/** Asks the provider to verify the saved key, and times the round trip. */
export async function checkProvider(id: string) {
  const started = performance.now();
  const done = (ok: boolean, message: string) => {
    checks = {
      ...checks,
      [id]: { at: Date.now(), ms: Math.round(performance.now() - started), ok, message },
    };
    listeners.forEach((listener) => listener());
  };
  try {
    await runBackend("provider.test", { provider: id, key: "" });
    done(true, "Connection verified.");
  } catch (error) {
    done(false, (error as Error).message);
    throw error;
  }
}

export const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const uses = (job: Job, id: string, fallback: string) =>
  (job.provider ?? job.cloud?.provider ?? fallback).toLowerCase().replace(/[^a-z]/g, "") === id;

/** The right-hand pane for one provider: is it working, and what is it doing right now. */
export function ProviderConnection({ id, onClose }: { id: string; onClose: () => void }) {
  const p = useSlice("preferences");
  const jobs = useSlice("jobs");
  const check = useProviderChecks()[id];
  const [checking, setChecking] = useState(false);
  const provider = providers.find((item) => item.id === id) ?? providers[0]!;
  const primary = p.defaultProvider === "realdebrid" ? "realdebrid" : "torbox";
  const connected = p.providerAccounts?.[id]?.connected ?? (id === "torbox" && p.provider);
  const active = jobs.filter((job) => job.status === "active" && uses(job, id, primary));
  const speed = active.reduce((total, job) => total + job.speed, 0);
  const slots = Math.max(parseInt(p.concurrency, 10) || 1, active.length);
  const status = !native
    ? "Demo connection"
    : !connected
      ? "Not connected"
      : !check
        ? "Connected"
        : check.ok
          ? "Everything is working"
          : "Needs attention";
  return (
    <>
      <InspectorHead title="Connection" onClose={onClose} closeLabel="Close connection details">
        <span className="tag">{check ? `Checked ${clock(check.at)}` : "Not checked yet"}</span>
      </InspectorHead>
      <div className="inspector-scroll">
        <div className="drawer-content inspector-body swap">
          <div className="status-line">
            <i
              className={`dot ${!connected && native ? "idle" : check && !check.ok ? "error" : ""}`}
            />
            {status}
          </div>
          <Facts
            items={[
              ["Provider", provider.name],
              ["Role", id === primary ? "Default" : "Fallback"],
              ["Last check", check ? `${check.ms} ms` : "—"],
              ["Speed now", speed > 0 ? `${speed.toFixed(1)} MB/s` : "—"],
            ]}
          />
          {check && !check.ok && (
            <div className="info-card error">
              <b>
                <Warning size={15} />
                The last check failed
              </b>
              <span>{check.message}</span>
            </div>
          )}
          <SectionHead note={`${active.length} of ${slots} slots`}>Downloading now</SectionHead>
          {active.length ? (
            <PickList
              items={active.map((job) => ({
                key: job.id,
                icon: <i className="dot" />,
                label: job.label,
                value: `${Math.round(job.progress)}%`,
              }))}
            />
          ) : (
            <p className="muted">Nothing is downloading through {provider.name} right now.</p>
          )}
        </div>
      </div>
      <div className="inspector-foot">
        <Button
          className="button-lg"
          disabled={!native || !connected}
          busy={checking}
          onClick={() => {
            setChecking(true);
            void checkProvider(id)
              .catch(() => {})
              .finally(() => setChecking(false));
          }}
        >
          <Activity size={16} />
          Test connection
        </Button>
        <IconButton
          label={`Open the ${provider.name} website`}
          onClick={() =>
            void openExternal(provider.site).catch(() => notify("The link could not open."))
          }
        >
          <ExternalLink size={17} />
        </IconButton>
      </div>
    </>
  );
}
