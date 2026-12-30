// The parts of the phone layout every page shares: the top bar and the floating dock that
// stand in for the desktop sidebar.
import { native } from "./backend";
import { BrandMark } from "./brand";
import { Search, Settings } from "./icons";
import { navigation, providerName } from "./navigation";
import { NotificationBell } from "./notification-center";
import { badgeLabel, dockCounts } from "./phone-labels";
import { navigate } from "./routing";
import { useSlice } from "./store";
import type { Page } from "./types";

/**
 * The bar at the top of a phone page. Discover shows the debrid account in it, over the
 * billboard; the other pages show the notifications there, which the sidebar holds on desktop.
 */
export function PhoneTopBar({
  onSearch,
  over = false,
  account = false,
}: {
  onSearch: () => void;
  /** Lies over the artwork behind it instead of taking up its own space. */
  over?: boolean;
  account?: boolean;
}) {
  const preferences = useSlice("preferences");
  const provider = providerName(preferences);
  const connected = !native || !!preferences.provider;
  return (
    <header className={`phone-top ${over ? "over" : ""}`}>
      <div className="phone-brand">
        <span className="phone-cap lime phone-brand-tile">
          <BrandMark />
        </span>
        <span>MoviBox</span>
      </div>
      <div className="phone-top-actions">
        {account ? (
          <button
            type="button"
            className="phone-cap phone-account"
            aria-label={`${provider} · ${native ? (connected ? "Connected" : "Not connected") : "Demo"}`}
            onClick={() => navigate("settings", "About & diagnostics")}
          >
            <i className={`phone-dot ${connected ? "" : "warning"}`} />
            {provider}
          </button>
        ) : (
          <NotificationBell side="bottom" onNavigate={() => {}} />
        )}
        <button
          type="button"
          className="phone-cap phone-icon"
          aria-label="Search movies and series"
          onClick={onSearch}
        >
          <Search size={18} />
        </button>
        <button
          type="button"
          className="phone-cap phone-icon"
          aria-label="Settings"
          onClick={() => navigate("settings", "Providers")}
        >
          <Settings size={18} />
        </button>
      </div>
    </header>
  );
}

/** The floating dock: the current page as a labeled key, the others as icons with their counts. */
export function PhoneDock({ page }: { page: Page }) {
  const counts = dockCounts(useSlice("jobs"), useSlice("rules"));
  const badges: Partial<Record<Page, { count: number; label: string }>> = {
    downloads: { count: counts.downloads, label: `${counts.downloads} in progress` },
    monitoring: { count: counts.monitoring, label: `${counts.monitoring} found` },
  };
  return (
    <div className="phone-dock-wrap">
      <nav className="phone-dock" aria-label="Main navigation">
        {navigation.map(({ page: target, label, icon: Icon }) => {
          const current = page === target;
          const badge = badges[target]?.count ? badges[target] : undefined;
          return (
            <a
              key={target}
              href={`#/${target}`}
              className={`phone-dock-item ${current ? "phone-cap on" : ""}`}
              aria-label={badge ? `${label}, ${badge.label}` : label}
              aria-current={current ? "page" : undefined}
            >
              <Icon size={20} />
              {current && <span>{label}</span>}
              {badge && (
                <b className="phone-badge" aria-hidden="true">
                  {badgeLabel(badge.count)}
                </b>
              )}
            </a>
          );
        })}
      </nav>
    </div>
  );
}
