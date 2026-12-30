import { CatalogSettings, TmdbAttribution } from "./catalog-settings";
import { BackupSettings } from "./backup-settings";
import { UpdateSettings } from "./update-settings";
import { FeedbackSettings } from "./feedback";
import { PolicySettings } from "./policies";
import { ProviderAccounts } from "./provider-settings";
import { SubtitleSettings } from "./subtitle-settings";
import { ProviderConnection, providers } from "./provider-connection";
import { MediaServerSettings } from "./media-server-settings";
import { NotificationSettings } from "./notification-settings";
import { matchingSections, settingsSections } from "./settings-sections";
import { StageBar } from "./stage";
import { TraktSettings } from "./trakt-settings";
import { SourcesSettings } from "./sources-settings";
import { backend, native } from "./backend";
import { handheld, os, worded } from "./device";
import { LogsDialog } from "./activity";
import { runBackend } from "./store";
import { Presence } from "./motion";
import licenseTexts from "./licenses.json";
import { useEffect, useState } from "react";
import { Copy, Download, ExternalLink, iconStyles, Search, X } from "./icons";
import { BrandMark } from "./brand";
import { defaultPreferences } from "./model";
import { usePhone } from "./phone";
import { PhoneSettingsList, PhoneSettingsSection } from "./phone-settings";
import { useVideoPlace } from "./phone-place";
import { PhoneStorage } from "./phone-storage";
import { leaveTo, navigate, routeParam } from "./routing";
import { demoHandoff, notify, preference, resetDemo, updateDemo, useSlice } from "./store";
import { ScheduleModal } from "./schedule-editor";
import { describeSchedule } from "./schedule";
import { languageOptions, qualityOptions } from "./release-options";
import {
  ActionGroup,
  Banner,
  Button,
  CheckBox,
  Choice,
  Confirm,
  Drawer,
  FolderChoice,
  IconButton,
  Input,
  Modal,
  SettingRow,
  Toggle,
} from "./ui";
import type { Preferences, Scenario } from "./types";
export { settingsSections };
export function Settings({ section, onFeedback }: { section?: string; onFeedback: () => void }) {
  const active = settingsSections.includes(section ?? "") ? section! : "Providers";
  const phone = usePhone();
  const [query, setQuery] = useState("");
  const found = matchingSections(query);
  const inspected =
    active === "Providers" && providers.find((item) => item.id === routeParam("provider"))?.id;
  const content = (
    <div
      key={active}
      role="region"
      aria-label={`${active} settings`}
      tabIndex={0}
      className={`settings-content ${["Appearance", "Shortcuts", "Notifications"].includes(active) ? "settings-content-compact" : ""}`}
    >
      {active === "Providers" ? (
        <ProviderAccounts />
      ) : active === "Sources & add-ons" ? (
        <SourcesSettings />
      ) : active === "Subtitles" ? (
        <SubtitleSettings />
      ) : active === "Catalog" ? (
        <CatalogSettings />
      ) : active === "Trakt" ? (
        <TraktSettings />
      ) : active === "Media server" ? (
        <MediaServerSettings />
      ) : active === "Storage" ? (
        <StorageSettings />
      ) : active === "Backup & restore" ? (
        <BackupSettings />
      ) : active === "Downloads" ? (
        <DownloadSettings />
      ) : active === "Scheduling" ? (
        <SchedulingSettings />
      ) : active === "Appearance" ? (
        <AppearanceSettings />
      ) : active === "Shortcuts" ? (
        <ShortcutSettings />
      ) : active === "Notifications" ? (
        <NotificationSettings />
      ) : active === "Feedback" ? (
        <FeedbackSettings onFeedback={onFeedback} />
      ) : active === "Updates" ? (
        <>
          <Intro
            title="Updates"
            description={worded(
              `MoviBox ${__APP_VERSION__} · Checks for a new version and installs it by itself.`,
              `MoviBox ${__APP_VERSION__} is installed on this phone.`,
            )}
          />
          <UpdateSettings />
        </>
      ) : active === "Privacy & legal" ? (
        <PolicySettings />
      ) : (
        <AboutSettings />
      )}
    </div>
  );
  const connection = (
    <Presence>
      {inspected && (
        <Drawer
          key="connection"
          bare
          title="Connection"
          onClose={() => leaveTo("settings", "Providers")}
        >
          <ProviderConnection id={inspected} onClose={() => leaveTo("settings", "Providers")} />
        </Drawer>
      )}
    </Presence>
  );
  if (phone)
    return (
      <>
        {section && settingsSections.includes(section) ? (
          <PhoneSettingsSection name={active}>{content}</PhoneSettingsSection>
        ) : (
          <PhoneSettingsList />
        )}
        {connection}
      </>
    );
  return (
    <>
      <section className="page settings-page">
        <StageBar title="Settings">
          <span className="spacer" />
          <label className="stage-search">
            <Search size={15} />
            <Input
              placeholder="Search settings"
              aria-label="Search settings"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                // The Enter that starts editing has already been handled by the input.
                if (event.key === "Enter" && !event.defaultPrevented && query.trim() && found[0])
                  navigate("settings", found[0].name);
              }}
            />
            {query && (
              <IconButton label="Clear the settings search" onClick={() => setQuery("")}>
                <X size={14} />
              </IconButton>
            )}
          </label>
        </StageBar>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            {found.map(({ name, icon: Icon }) => (
              <button
                key={name}
                className={active === name ? "selected" : ""}
                aria-current={active === name ? "page" : undefined}
                onClick={() => navigate("settings", name)}
              >
                <Icon size={16} />
                {name}
              </button>
            ))}
            {!found.length && <p className="muted">No settings match “{query.trim()}”.</p>}
          </nav>
          {content}
        </div>
      </section>
      {connection}
    </>
  );
}
function Intro({ title, description }: { title: string; description: string }) {
  return (
    <div className="settings-intro">
      <h2>{title}</h2>
      <p>{description}</p>
    </div>
  );
}
function SelectPreference({
  name,
  title,
  description,
  options,
}: {
  name: keyof Preferences;
  title: string;
  description?: string;
  options: string[];
}) {
  const p = useSlice("preferences");
  return (
    <SettingRow title={title} description={description}>
      <Choice
        label={title}
        value={String(p[name])}
        options={options}
        onChange={(v) => preference(name, v as never)}
      />
    </SettingRow>
  );
}
function TogglePreference({
  name,
  title,
  description,
}: {
  name: keyof Preferences;
  title: string;
  description?: string;
}) {
  const p = useSlice("preferences");
  return (
    <SettingRow title={title} description={description}>
      <Toggle
        checked={Boolean(p[name])}
        label={title}
        onChange={(v) => preference(name, v as never)}
      />
    </SettingRow>
  );
}
function TextPreference({
  name,
  title,
  description,
}: {
  name: "movieFolder" | "seriesFolder";
  title: string;
  description: string;
}) {
  const preferences = useSlice("preferences");
  return (
    <SettingRow title={title} description={description}>
      <Input
        aria-label={title}
        value={preferences[name]}
        onChange={(e) => preference(name, e.target.value)}
      />
    </SettingRow>
  );
}
function NumberPreference({
  name,
  title,
  description,
  min = 0,
  max = 9999,
}: {
  name: "maxSize" | "reserve" | "concurrency" | "retries";
  title: string;
  description?: string;
  min?: number;
  max?: number;
}) {
  const p = useSlice("preferences");
  const [draft, setDraft] = useState(p[name]);
  const [error, setError] = useState(false);
  return (
    <>
      <SettingRow title={title} description={description}>
        <Input
          type="number"
          aria-label={title}
          min={min}
          max={max}
          value={draft}
          aria-invalid={error}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(false);
          }}
          onBlur={() => {
            if (!draft.trim() || !Number.isFinite(+draft) || +draft < min || +draft > max) {
              setError(true);
              return;
            }
            preference(name, draft);
          }}
        />
      </SettingRow>
      {error && (
        <small className="error" role="alert">
          Enter a number between {min} and {max}.
        </small>
      )}
    </>
  );
}
function StorageSettings() {
  const p = useSlice("preferences");
  const scenario = useSlice("scenario");
  const [disk, setDisk] = useState<{ free: number; total: number }>();
  const [storageError, setStorageError] = useState("");
  const place = useVideoPlace();
  const checkStorage = () => {
    void backend<{ free: number; total: number }>("storage")
      .then((v) => {
        setDisk(v);
        setStorageError("");
      })
      .catch((e: Error) => setStorageError(e.message));
  };
  useEffect(() => {
    if (native) checkStorage();
  }, [p.folder]);
  return (
    <>
      <Intro
        title="Storage"
        description={worded(
          "Choose where files live and how MoviBox organizes them.",
          "See where your videos are kept and how MoviBox organizes them.",
        )}
      />
      {handheld ? (
        <PhoneStorage folder={p.folder} place={place} />
      ) : (
        <SettingRow title="Library location" description={`Current location: ${p.folder}`}>
          <FolderChoice
            actionText="Change folder"
            value={p.folder}
            onChange={(v) => {
              preference("folder", v);
              if (!native) notify("Demo destination changed. No folder was created.");
            }}
          />
        </SettingRow>
      )}
      <div className="storage-usage">
        <small>
          {native
            ? storageError ||
              (disk
                ? `${((disk.total - disk.free) / 1e9).toFixed(1)} GB used · ${(disk.free / 1e9).toFixed(1)} GB available`
                : "Checking storage…")
            : "142.6 GB used · 357.4 GB available · demo volume"}
        </small>
        <div className="progress primary-text">
          <span
            style={{
              width: native ? (disk ? `${100 * (1 - disk.free / disk.total)}%` : "0%") : "29%",
            }}
          />
        </div>
      </div>
      {(native
        ? Boolean(storageError)
        : scenario === "storage-error" || p.folder.includes("External")) && (
        <Banner title={worded("Destination unavailable", "Storage unavailable")} tone="error">
          {worded(
            "Reconnect the drive or choose a local folder before downloading.",
            "MoviBox could not read its storage on this phone. Close MoviBox, open it again, then retry.",
          )}
        </Banner>
      )}
      <TextPreference
        name="movieFolder"
        title="Movie folder"
        description={worded(
          "New movies are saved below the library location.",
          "New movies are saved in this folder, inside the one shown above.",
        )}
      />
      <TextPreference
        name="seriesFolder"
        title="Series folder"
        description="Episodes are grouped into series and season folders."
      />
      <SelectPreference
        name="naming"
        title="Filename format"
        description="Used for new downloads; existing files are never renamed."
        options={["Title (Year)", "Title / Quality", "Original file names"]}
      />
      <NumberPreference
        name="reserve"
        title="Keep free space (GB)"
        description={worded(
          "Stop new transfers before the disk gets too full.",
          "Stop new transfers before the phone gets too full.",
        )}
        min={1}
        max={1000}
      />
      <TogglePreference
        name="cleanup"
        title="Clean up temporary files"
        description="Remove temporary files after a successful transfer."
      />
      {!handheld && (
        <ActionGroup>
          <Button
            onClick={() => (native ? checkStorage() : demoHandoff("Check folder permissions"))}
          >
            Check folder permissions
          </Button>
        </ActionGroup>
      )}
    </>
  );
}
function DownloadSettings() {
  return (
    <>
      <Intro
        title="Downloads"
        description="Defaults apply to new downloads. Existing jobs keep their current choices."
      />
      <SelectPreference
        name="quality"
        title="Preferred quality"
        description="Rank source quality before file size."
        options={qualityOptions}
      />
      <SelectPreference
        name="language"
        title="Audio language"
        description="Prefer matching audio when source metadata is available."
        options={languageOptions}
      />
      <NumberPreference
        name="maxSize"
        title="Maximum file size (GB)"
        description="Set a size ceiling for each file."
        min={1}
        max={500}
      />
      <NumberPreference
        name="concurrency"
        title="Concurrent transfers"
        description="How many files can download at the same time."
        min={1}
        max={10}
      />
      <SelectPreference
        name="bandwidth"
        title="Download speed limit"
        description="Applies across all active file transfers."
        options={["Unlimited", "5 MB/s", "10 MB/s", "25 MB/s", "50 MB/s"]}
      />
      <NumberPreference
        name="retries"
        title="Automatic retries"
        description="Retry temporary errors before asking for attention."
        min={0}
        max={10}
      />
      <TogglePreference
        name="duplicates"
        title="Skip duplicate files"
        description="Check queued jobs and existing files before adding a download."
      />
    </>
  );
}
function SchedulingSettings() {
  const p = useSlice("preferences");
  const [custom, setCustom] = useState(false);
  return (
    <>
      <Intro
        title="Scheduling"
        description="Control when monitoring runs and when files can transfer."
      />
      <SettingRow
        title="Default monitoring schedule"
        description={`${describeSchedule(p)} · ${p.timezone}. New rules use this schedule; existing rules keep their settings.`}
      >
        <Button onClick={() => setCustom(true)}>Edit schedule</Button>
      </SettingRow>
      <SelectPreference
        name="transferWindow"
        title="Default download window"
        description="Checks can still run outside this window."
        options={["Any time", "Overnight · 00:00–07:00", "Evening · 18:00–23:00"]}
      />
      {!handheld && (
        <>
          <TogglePreference
            name="autoStart"
            title="Start MoviBox at sign-in"
            description="Resume scheduled checks after you sign in to this device."
          />
          <TogglePreference
            name="background"
            title="Keep running when the window closes"
            description="Downloads and scheduled checks continue in the background. Reopen the app from the Dock or taskbar."
          />
        </>
      )}
      <TogglePreference
        name="catchUp"
        title="Run missed checks when the app starts"
        description="Run one catch-up check per rule, without replaying every missed time."
      />
      <Banner
        title={worded(
          "Sleeping or quit applications cannot check",
          "What keeps running when you leave MoviBox",
        )}
      >
        {worded(
          native
            ? "The native scheduler keeps running while the app is open, even with its window hidden. Enable launch at sign-in to restart it when you log in. Quit apps and sleeping devices cannot run checks."
            : "These preferences are saved for the future desktop adapter. No background tasks run in this preview.",
          "Downloads keep running in the background and with the screen off, and a notification says so. Swiping MoviBox away from the recent apps stops them; they resume when you open it again. Android 15 and later allow this for about six hours a day. Checks need MoviBox open: when you leave it and nothing is downloading, the phone can pause it, and checks wait until you come back.",
        )}
      </Banner>
      <Presence>
        {custom && (
          <ScheduleModal
            key="ScheduleModal"
            value={p}
            onClose={() => setCustom(false)}
            onSave={async (schedule) => {
              if (native) await runBackend("preferences", schedule);
              else
                updateDemo((state) => ({
                  ...state,
                  preferences: { ...state.preferences, ...schedule },
                }));
              setCustom(false);
            }}
          />
        )}
      </Presence>
    </>
  );
}
function AppearanceSettings() {
  const p = useSlice("preferences");
  return (
    <>
      <Intro title="Appearance" description="Your color, with the same compact MoviBox layout." />
      <SelectPreference
        name="theme"
        title="Theme"
        description="Use a fixed theme or follow your system appearance."
        options={["Dark", "Light", "System"]}
      />
      <SettingRow title="Accent color" description="Used for actions and selection.">
        <div className="accent-choice">
          {["#D2F34C", "#F08B64", "#83AFF0", "#B69BDC", "#76C792"].map((color) => (
            <button
              key={color}
              type="button"
              className="accent-swatch"
              style={{ backgroundColor: color }}
              aria-label={`Use accent ${color}`}
              aria-pressed={p.accent.toUpperCase() === color}
              onClick={() => preference("accent", color)}
            />
          ))}
          <label className="accent-custom">
            <input
              type="color"
              aria-label="Accent color"
              value={p.accent}
              onChange={(e) => preference("accent", e.target.value)}
            />
            <span>{p.accent.toUpperCase()}</span>
          </label>
        </div>
      </SettingRow>
      <SelectPreference
        name="density"
        title="Density"
        description="Control the space around lists and interface controls."
        options={["Compact", "Comfortable"]}
      />
      <SelectPreference
        name="radius"
        title="Corner radius"
        description="Adjust component corners without changing the layout."
        options={["6", "10", "14"]}
      />
      <SettingRow title="Icon style" description="Choose how icons are drawn across the app.">
        <Choice
          label="Icon style"
          value={p.iconStyle ?? "Regular"}
          options={[...iconStyles]}
          onChange={(v) => preference("iconStyle", v)}
        />
      </SettingRow>
      <TogglePreference
        name="glass"
        title="Translucent surfaces"
        description="Use glass on eligible menus and overlays."
      />
      <TogglePreference
        name="shadows"
        title="Interface shadows"
        description="Add subtle depth to popovers and dialogs."
      />
      {!handheld && (
        <TogglePreference
          name="customCursor"
          title="MoviBox cursor"
          description="Use filled cursors that follow your theme. Resize cursors stay standard."
        />
      )}
      <SelectPreference
        name="motion"
        title="Motion"
        description="Follow your system preference for reduced motion."
        options={["Use system setting", "Reduce"]}
      />
      <ActionGroup>
        <Button
          onClick={() => {
            updateDemo((s) => ({
              ...s,
              preferences: {
                ...s.preferences,
                ...Object.fromEntries(
                  [
                    "theme",
                    "accent",
                    "density",
                    "radius",
                    "glass",
                    "shadows",
                    "motion",
                    "customCursor",
                    "iconStyle",
                  ].map((k) => [k, defaultPreferences[k as keyof Preferences]]),
                ),
              },
            }));
            notify("Appearance reset.");
          }}
        >
          Reset appearance
        </Button>
      </ActionGroup>
    </>
  );
}
function ShortcutSettings() {
  const p = useSlice("preferences");
  const [capture, setCapture] = useState<string | null>(null);
  const [binding, setBinding] = useState("");
  const [conflict, setConflict] = useState("");
  return (
    <>
      <Intro
        title="Shortcuts"
        description="Use your own key bindings. Focusing a control does not activate it."
      />
      {Object.entries(p.shortcuts).map(([name, key]) => (
        <SettingRow
          key={name}
          title={name}
          description={
            {
              Search: "Find a movie or series.",
              Discover: "Browse movies and series.",
              Downloads: "Open the download queue.",
              Monitoring: "Review your monitoring rules.",
              Library: "Browse files in your library.",
              Settings: "Open app preferences.",
              "Close panel": "Close the topmost menu, panel or dialog.",
              "Select all": "Select items in the current list.",
              "Pause or resume": "Applies to the focused download row.",
            }[name]
          }
        >
          <Button
            className="shortcut-key"
            onClick={() => {
              setCapture(name);
              setBinding("");
              setConflict("");
            }}
          >
            <kbd>{key}</kbd>
          </Button>
        </SettingRow>
      ))}
      <Banner title="Focus first, activate second">
        Tab moves focus. Enter activates an input. Escape leaves editing before closing its parent.
      </Banner>
      <ActionGroup>
        <Button
          onClick={() => {
            preference("shortcuts", { ...defaultPreferences.shortcuts });
            notify("Shortcuts restored.");
          }}
        >
          Reset shortcuts
        </Button>
      </ActionGroup>
      <Presence>
        {capture && (
          <Modal
            key="Modal"
            title={`Shortcut for ${capture}`}
            description="Press a key combination, then save it."
            onClose={() => setCapture(null)}
            footer={
              <>
                <Button onClick={() => setCapture(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  disabled={!binding || !!conflict}
                  onClick={() => {
                    preference("shortcuts", { ...p.shortcuts, [capture]: binding });
                    setCapture(null);
                    notify("Shortcut saved.");
                  }}
                >
                  Save shortcut
                </Button>
              </>
            }
          >
            <div
              tabIndex={0}
              role="textbox"
              aria-label="Record shortcut"
              className="shortcut-capture"
              onKeyDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return;
                const combo = [
                  e.metaKey ? "⌘" : e.ctrlKey ? "Ctrl" : "",
                  e.altKey ? "Alt" : "",
                  e.shiftKey ? "Shift" : "",
                  e.key.length === 1 ? e.key.toUpperCase() : e.key,
                ]
                  .filter(Boolean)
                  .join(" ");
                setBinding(combo);
                setConflict(
                  Object.entries(p.shortcuts).find(
                    ([name, value]) => name !== capture && value === combo,
                  )?.[0] ?? "",
                );
              }}
            >
              {binding || "Click here, then press your shortcut"}
            </div>
            {conflict && (
              <Banner title={`Already assigned to ${conflict}`} tone="warning">
                <Button
                  onClick={() => {
                    const next = { ...p.shortcuts };
                    delete next[conflict];
                    next[capture] = binding;
                    preference("shortcuts", next);
                    setCapture(null);
                  }}
                >
                  Replace existing shortcut
                </Button>
              </Banner>
            )}
          </Modal>
        )}
      </Presence>
    </>
  );
}
async function exportReport(includePaths: boolean) {
  if (native) {
    try {
      const report = await backend("diagnostics");
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        defaultPath: "moviebox-diagnostics.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path) return;
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("save_text_file", { path, contents: JSON.stringify(report, null, 2) });
      notify("Diagnostics exported locally.");
    } catch (error) {
      notify((error as Error).message);
    }
    return;
  }
  const report = {
    product: "MoviBox",
    version: `${__APP_VERSION__}-ui-preview`,
    mode: "demo",
    timestamp: new Date().toISOString(),
    health: {
      ui: "available",
      provider: "demo adapter",
      filesystem: "not connected",
      scheduler: "not connected",
    },
    ...(includePaths ? { examplePath: "Movies / Example title (2024)" } : {}),
  };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "moviebox-diagnostics.json";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify("Report exported locally. Nothing was sent.");
}
const appName = os === "android" ? "Android app" : os === "ios" ? "iOS app" : "Desktop app";

function AboutSettings() {
  const scenario = useSlice("scenario");
  const preferences = useSlice("preferences");
  const [modal, setModal] = useState<"logs" | "export" | "licenses" | "tray" | null>(null);
  const [quit, setQuit] = useState(false);
  const [paths, setPaths] = useState(false);
  const [license, setLicense] = useState("");
  return (
    <>
      <Intro
        title="About & diagnostics"
        description="App information and tools for resolving problems."
      />
      <div className="about-identity">
        <BrandMark />
        <div>
          <h3>MoviBox</h3>
          <p>
            {`${appName} · `}
            {__APP_VERSION__}
            {!native && " UI preview"}
          </p>
        </div>
      </div>
      <TmdbAttribution />
      <UpdateSettings />
      <dl className="health-list">
        <div>
          <dt>
            {preferences.defaultProvider === "realdebrid" ? "Real-Debrid" : "TorBox"} connection
          </dt>
          <dd>
            {native ? (preferences.provider ? "Configured" : "Not connected") : "Demo adapter"}
          </dd>
        </div>
        <div>
          <dt>Download engine</dt>
          <dd>{native ? "Native service running" : "Not connected to preview"}</dd>
        </div>
        <div>
          <dt>Scheduler</dt>
          <dd>{native ? "Native service running" : "Not connected to preview"}</dd>
        </div>
        <div>
          <dt>{worded("Library folder", "Videos are kept in")}</dt>
          <dd>{native ? preferences.folder : "Demo destination · not verified"}</dd>
        </div>
      </dl>
      <ActionGroup>
        <Button
          onClick={async () => {
            try {
              if (native) {
                await navigator.clipboard.writeText(
                  JSON.stringify(await backend("diagnostics"), null, 2),
                );
                notify("Diagnostics copied.");
                return;
              }
              await navigator.clipboard.writeText(
                `MoviBox ${__APP_VERSION__} UI preview\nProvider: demo adapter\nDownload engine and scheduler: not connected\nLibrary folder: not verified\nCredentials and paths excluded.`,
              );
              notify("Diagnostics copied. Credentials and paths excluded.");
            } catch {
              notify("Clipboard unavailable. Use Export diagnostics to save a report.");
            }
          }}
        >
          <Copy size={15} />
          Copy diagnostics
        </Button>
        <Button onClick={() => setModal("export")}>
          <Download size={15} />
          Export diagnostics
        </Button>
        <Button onClick={() => setModal("logs")}>
          <ExternalLink size={15} />
          Open logs
        </Button>
      </ActionGroup>
      <Banner title="Safe diagnostic exports">
        Credentials and private source URLs are excluded. Review logs before sharing.
      </Banner>
      <ActionGroup>
        <Button onClick={() => navigate("settings", "Privacy & legal")}>Privacy & legal</Button>
        <Button onClick={() => setModal("licenses")}>Open-source licenses</Button>
        <Button onClick={() => (native ? setModal("export") : demoHandoff("Report a problem"))}>
          <ExternalLink size={15} />
          Report a problem
        </Button>
      </ActionGroup>
      {!native && (
        <section className="preview-tools" aria-label="UI preview tools">
          <h3>UI preview tools</h3>
          <SettingRow
            title="Preview scenario"
            description="Exercise loading, error and recovery states without real services."
          >
            <Choice
              label="Preview scenario"
              value={scenario}
              options={[
                "normal",
                "empty",
                "offline",
                "no-source",
                "provider-error",
                "storage-error",
                "loading",
              ]}
              onChange={(v) => {
                updateDemo((s) => ({ ...s, scenario: v as Scenario }));
                notify(`Preview scenario: ${v}`);
              }}
            />
          </SettingRow>
          <ActionGroup align="start">
            <Button onClick={() => navigate("setup")}>Preview first-run setup</Button>
            {!handheld && (
              <Button onClick={() => setModal("tray")}>Preview menu bar controls</Button>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                resetDemo();
                notify("Demo workspace restored. Legacy app data was not changed.");
              }}
            >
              Reset demo workspace
            </Button>
          </ActionGroup>
        </section>
      )}
      <Presence>
        {modal === "logs" && <LogsDialog key="logs" onClose={() => setModal(null)} />}
        {modal && modal !== "logs" && (
          <Modal
            key="Modal"
            title={
              modal === "export"
                ? "Export diagnostics"
                : modal === "tray"
                  ? "MoviBox menu bar"
                  : "Open-source licenses"
            }
            onClose={() => setModal(null)}
            footer={
              modal === "export" ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    exportReport(paths);
                    setModal(null);
                  }}
                >
                  Export report
                </Button>
              ) : undefined
            }
          >
            {modal === "tray" ? (
              <div className="stack">
                <Button
                  onClick={() => {
                    setModal(null);
                    navigate("discover");
                  }}
                >
                  Open MoviBox
                </Button>
                <Button
                  onClick={() => {
                    updateDemo((s) => ({
                      ...s,
                      jobs: s.jobs.map((j) =>
                        j.status === "active" ? { ...j, status: "paused", speed: 0 } : j,
                      ),
                    }));
                    notify("All demo transfers paused.");
                  }}
                >
                  Pause all downloads
                </Button>
                <Button
                  onClick={() => {
                    setModal(null);
                    navigate("settings");
                  }}
                >
                  Settings
                </Button>
                <Button onClick={() => setQuit(true)}>Quit MoviBox…</Button>
              </div>
            ) : modal === "export" ? (
              <>
                <Banner title="Private by default">
                  Keys, add-on URLs, and personal data are excluded. This report is downloaded
                  locally and is never sent.
                </Banner>
                {!native && (
                  <label className="row">
                    <CheckBox
                      checked={paths}
                      onChange={setPaths}
                      label="Include example file paths"
                    />
                    Include demo file paths
                  </label>
                )}
              </>
            ) : (
              <>
                <div className="stack">
                  {[
                    "React · MIT",
                    "Base UI · MIT",
                    "Lucide · ISC",
                    "blackridder22UI · owned component source",
                  ].map((l) => (
                    <Button key={l} onClick={() => setLicense(l)}>
                      {l}
                    </Button>
                  ))}
                </div>
                {license && (
                  <Banner title={license}>
                    <pre className="license-text">
                      {licenseTexts[license.split(" · ")[0] as keyof typeof licenseTexts] ??
                        "MoviBox adapts the owned blackridder22UI component patterns, distributed from your local source library. Base UI supplies interaction behavior; Paper supplies MoviBox styles."}
                    </pre>
                  </Banner>
                )}
              </>
            )}
          </Modal>
        )}
      </Presence>
      <Presence>
        {quit && (
          <Confirm
            key="Confirm"
            title="Quit MoviBox?"
            description="The desktop app stops downloads and scheduled checks when it quits. This preview pauses demo transfers and leaves the browser open."
            confirm="Simulate quit"
            onClose={() => setQuit(false)}
            onConfirm={() => {
              updateDemo((s) => ({
                ...s,
                jobs: s.jobs.map((j) =>
                  j.status === "active" ? { ...j, status: "paused", speed: 0 } : j,
                ),
              }));
              setModal(null);
              notify("Quit simulated. Demo transfers paused.");
            }}
          />
        )}
      </Presence>
    </>
  );
}
