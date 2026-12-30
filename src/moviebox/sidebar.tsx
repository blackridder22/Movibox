import { native } from "./backend";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Tooltip } from "@base-ui/react/tooltip";
import {
  Compass,
  Download,
  History,
  Library,
  MessageSquare,
  Monitor,
  PanelLeft,
  Plug,
  Search,
  Settings,
} from "./icons";
import { BrandMark } from "./brand";
import { mediaById } from "./model";
import { hasUpgrade, ruleGroup } from "./monitoring-rules";
import { NotificationBell } from "./notification-center";
import { scopeMark } from "./monitoring-scope";
import { preference, useSlice } from "./store";
import { navigate } from "./routing";
import { upgradeLabel } from "./upgrades";
import type { Page, Rule } from "./types";

const navigation = [
  { page: "discover", label: "Discover", icon: Compass },
  { page: "downloads", label: "Downloads", icon: Download },
  { page: "monitoring", label: "Monitoring", icon: Monitor },
  { page: "library", label: "Library", icon: Library },
  { page: "history", label: "History", icon: History },
] as const;

const queueStatuses = ["active", "queued", "paused", "failed", "preparing", "scheduled"];

// The short note beside each monitor: what it watches and where it stands.
function monitorNote(rule: Rule) {
  const scope = rule.upgrade
    ? upgradeLabel(rule)
    : mediaById(rule.mediaId).kind === "series"
      ? scopeMark(rule)
      : rule.quality.split(" ")[0];
  const group = ruleGroup(rule);
  if (group === "needs") return "Action needed";
  if (group === "complete") return "Complete";
  if (group === "paused") return `${scope} · paused`;
  if (rule.running) return "Checking…";
  if (rule.upgrade) return hasUpgrade(rule) ? "Upgrade found" : scope;
  if (group === "downloading") return `${scope} · downloading`;
  if (native && rule.nextCheckAt) {
    const next = new Date(rule.nextCheckAt);
    const sameDay = next.toDateString() === new Date().toDateString();
    return `${scope} · ${next.toLocaleString(
      [],
      sameDay ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short" },
    )}`;
  }
  return `${scope} · watching`;
}

function NavHint({
  label,
  compact,
  children,
}: {
  label: string;
  compact: boolean;
  children: ReactElement;
}) {
  return (
    <Tooltip.Root disabled={!compact}>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner side="right" sideOffset={12} className="tooltip-positioner">
          <Tooltip.Popup className="tooltip">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function SidebarContent({
  page,
  detail,
  compact,
  onToggle,
  onNavigate,
  onFeedback,
  onSearch,
  toggleRef,
}: {
  page: Page;
  detail?: string;
  compact: boolean;
  onToggle: () => void;
  onNavigate: () => void;
  onFeedback: () => void;
  onSearch: () => void;
  toggleRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const preferences = useSlice("preferences");
  const jobs = useSlice("jobs");
  const rules = useSlice("rules");
  const provider = preferences.defaultProvider === "realdebrid" ? "Real-Debrid" : "TorBox";
  const connected = !native || !!preferences.provider;
  const active = jobs.filter((j) => j.status === "active");
  const queued = jobs.filter((j) => queueStatuses.includes(j.status)).length;
  const speed = active.reduce((total, job) => total + job.speed, 0);
  const progress = active.length
    ? active.reduce((total, job) => total + job.progress, 0) / active.length
    : 0;
  const providerState = native ? (connected ? "Connected" : "Not connected") : "Demo";
  const providerLabel = `${provider} · ${providerState}`;
  const toggleLabel = compact ? "Expand sidebar" : "Collapse sidebar";
  return (
    <>
      <div className="brand">
        <span className="brand-tile">
          <BrandMark />
        </span>
        <span className="brand-word">MoviBox</span>
        <NavHint label={toggleLabel} compact>
          <button
            ref={toggleRef}
            className="sidebar-toggle"
            aria-label={toggleLabel}
            aria-expanded={!compact}
            onClick={onToggle}
          >
            <PanelLeft size={16} />
          </button>
        </NavHint>
      </div>
      <NavHint label="Search" compact={compact}>
        <button
          className="sidebar-search"
          aria-label="Search movies and series"
          onClick={() => {
            onNavigate();
            onSearch();
          }}
        >
          <Search size={15} />
          <span>Search</span>
          {preferences.shortcuts.Search && <kbd>{preferences.shortcuts.Search}</kbd>}
        </button>
      </NavHint>
      <nav aria-label="Main navigation">
        {navigation.map(({ page: target, label, icon: Icon }) => {
          const count =
            target === "downloads" ? queued : target === "monitoring" ? rules.length : 0;
          return (
            // The rail has no room for a count, so its tooltip carries the number.
            <NavHint key={target} label={count ? `${label} · ${count}` : label} compact={compact}>
              <a
                aria-label={label}
                href={`#/${target}`}
                onClick={onNavigate}
                className={`nav-item ${page === target ? "selected" : ""}`}
                aria-current={page === target ? "page" : undefined}
              >
                <Icon size={16} weight={page === target ? "fill" : undefined} />
                <span>{label}</span>
                {count > 0 && (
                  <b className={`count ${target === "downloads" && active.length ? "live" : ""}`}>
                    {count}
                  </b>
                )}
              </a>
            </NavHint>
          );
        })}
      </nav>
      {rules.length > 0 && (
        <nav aria-label="Monitors" className="sidebar-monitors">
          <div className="sidebar-label">Monitors</div>
          {rules.slice(0, 4).map((rule) => (
            <a
              key={rule.id}
              href={`#/monitoring/${encodeURIComponent(rule.id)}`}
              onClick={onNavigate}
              className={`monitor-item ${page === "monitoring" && detail === rule.id ? "selected" : ""}`}
            >
              <i
                className={`dot ${rule.status === "error" ? "warning" : rule.status === "active" ? "" : "idle"}`}
                aria-hidden="true"
              />
              <span>{rule.name}</span>
              <em>{monitorNote(rule)}</em>
            </a>
          ))}
        </nav>
      )}
      <NavHint label={providerLabel} compact={compact}>
        <button
          className="provider-status"
          aria-label={providerLabel}
          onClick={() => {
            navigate("settings", "About & diagnostics");
            onNavigate();
          }}
        >
          {compact ? (
            <>
              <Plug size={16} />
              <i className={`dot ${connected ? "" : "warning"}`} aria-hidden="true" />
            </>
          ) : (
            <>
              <span className="provider-top">
                <i className={`dot ${connected ? "" : "warning"}`} aria-hidden="true" />
                <strong>{provider}</strong>
                <em className={native ? (connected ? "" : "warning") : "muted"}>{providerState}</em>
              </span>
              <span className="meter" aria-hidden="true">
                <i style={{ transform: `scaleX(${progress / 100})` }} />
              </span>
              <span className="provider-sub">
                <span>{active.length ? `${active.length} active` : "Idle"}</span>
                <span>{speed > 0 ? `${speed.toFixed(1)} MB/s` : "—"}</span>
              </span>
            </>
          )}
        </button>
      </NavHint>
      <div className="sidebar-foot">
        <NavHint label="Settings" compact={compact}>
          <a
            aria-label="Settings"
            href="#/settings/Providers"
            onClick={onNavigate}
            className={`nav-item ${page === "settings" ? "selected" : ""}`}
            aria-current={page === "settings" ? "page" : undefined}
          >
            <Settings size={16} weight={page === "settings" ? "fill" : undefined} />
            <span>Settings</span>
          </a>
        </NavHint>
        <NotificationBell onNavigate={onNavigate} />
        <NavHint label="Give feedback" compact>
          <button
            className="sidebar-toggle"
            aria-label="Give feedback"
            onClick={() => {
              onNavigate();
              onFeedback();
            }}
          >
            <MessageSquare size={16} />
          </button>
        </NavHint>
      </div>
    </>
  );
}

export function Sidebar({
  page,
  detail,
  onFeedback,
  onSearch,
}: {
  page: Page;
  detail?: string;
  onFeedback: () => void;
  onSearch: () => void;
}) {
  const preferences = useSlice("preferences");
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 760px)").matches);
  const [mobileOpen, setMobileOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const query = matchMedia("(max-width: 760px)");
    const change = () => {
      setNarrow(query.matches);
      setMobileOpen(false);
    };
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  const compact = narrow || preferences.sidebarCollapsed;
  return (
    <Tooltip.Provider delay={300}>
      <aside className={`sidebar ${compact ? "sidebar-collapsed" : ""}`} aria-label="Sidebar">
        <SidebarContent
          page={page}
          detail={detail}
          compact={compact}
          toggleRef={toggleRef}
          onFeedback={onFeedback}
          onSearch={onSearch}
          onNavigate={() => setMobileOpen(false)}
          onToggle={() =>
            narrow
              ? setMobileOpen(true)
              : preference("sidebarCollapsed", !preferences.sidebarCollapsed)
          }
        />
      </aside>
      <Dialog.Root open={narrow && mobileOpen} onOpenChange={setMobileOpen}>
        <Dialog.Portal className="modal-layer">
          <Dialog.Backdrop className="modal-backdrop" />
          <Dialog.Popup className="sidebar sidebar-mobile" finalFocus={toggleRef}>
            <Dialog.Title className="sr-only">Navigation</Dialog.Title>
            <SidebarContent
              page={page}
              detail={detail}
              compact={false}
              onFeedback={onFeedback}
              onSearch={onSearch}
              onToggle={() => setMobileOpen(false)}
              onNavigate={() => setMobileOpen(false)}
            />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </Tooltip.Provider>
  );
}
