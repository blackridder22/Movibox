import { useEffect, useMemo, useReducer, useState } from "react";
import { TitleArt } from "./artwork";
import { backend, native } from "./backend";
import { worded } from "./device";
import { continueWatching, episodeCode, type ContinueEntry } from "./continue-watching";
import { Shelf } from "./discover-home";
import { Monitor, Plus } from "./icons";
import { mediaById, registerMedia } from "./model";
import { isWatching, ruleState } from "./monitoring-rules";
import { Presence } from "./motion";
import { PosterCard } from "./poster-grid";
import { createMonitors } from "./quick-monitor";
import { navigate } from "./routing";
import { rulesFor } from "./rule-defaults";
import { scheduleSentence } from "./schedule";
import { notify, recordRecentSearch, useSlice } from "./store";
import { useTraktLists, type Watchlist } from "./trakt-lists";
import { Button, Modal } from "./ui";
import type { Media, Rule } from "./types";
import "./trakt-shelves.css";

type Open = (media: Media) => void;

/** "Monitor all" asks first when it would create more monitors than this. */
const askAbove = 5;
/** Episode lists fetched in one session, so a large import cannot flood the catalog. */
const maxLookups = 24;
const lookedUp = new Set<string>();
const noPaused: NonNullable<ReturnType<typeof useTraktLists>["paused"]> = [];

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

// Imported history names the series but not its episodes, so those are fetched here, one at a time.
function useEpisodeLists(unknown: string[], onLoaded: () => void) {
  const wanted = JSON.stringify(unknown);
  useEffect(() => {
    if (!native) return;
    let canceled = false;
    const load = async () => {
      for (const id of JSON.parse(wanted) as string[]) {
        if (canceled || lookedUp.size >= maxLookups) return;
        if (lookedUp.has(id)) continue;
        lookedUp.add(id);
        try {
          const media = await backend<Media>("detail", { id, kind: "series" });
          registerMedia(media.id === id ? [media] : [media, { ...media, id }]);
          onLoaded();
        } catch {
          // Without its episodes the next one is unknown, so the series stays out of the shelf.
        }
      }
    };
    void load();
    return () => {
      canceled = true;
    };
  }, [onLoaded, wanted]);
}

function useContinueWatching() {
  const watchStates = useSlice("watchStates");
  const paused = useTraktLists().paused ?? noPaused;
  // Counts loaded episode lists: they land in the catalog, which React does not watch.
  const [version, loaded] = useReducer((value: number) => value + 1, 0);
  const found = useMemo(
    () => ({ version, ...continueWatching({ watchStates, paused, mediaById }) }),
    [paused, version, watchStates],
  );
  useEpisodeLists(found.unknown, loaded);
  return found.entries;
}

function ContinueCard({
  entry,
  selected,
  onOpen,
}: {
  entry: ContinueEntry;
  selected: boolean;
  onOpen: Open;
}) {
  const { media, season, progress } = entry;
  const code = episodeCode(entry);
  const percent = progress === undefined ? 0 : Math.max(1, Math.round(progress));
  const state = percent ? `${percent}% watched on Trakt` : entry.episodeTitle || "Next episode";
  const tag = code ? (percent ? code : `${code} next`) : "Movie";
  const open = () => {
    if (season === undefined) onOpen(media);
    else {
      recordRecentSearch({ mediaId: media.id, title: media.title, kind: media.kind });
      navigate("discover", media.id, { season });
    }
  };
  return (
    <button
      className={`wide-card ${selected ? "selected" : ""}`}
      aria-label={`View ${media.title}, ${tag}. ${state}`}
      onClick={open}
    >
      <span className="wide-wrap">
        <TitleArt media={media} size="w300" />
        <span className="tag tag-dark">{tag}</span>
        {percent > 0 && (
          <span className="wide-progress">
            <i style={{ width: `${percent}%` }} />
          </span>
        )}
      </span>
      <span className="poster-title">{media.title}</span>
      <small>{state}</small>
    </button>
  );
}

/** Series with an episode left to watch, and whatever Trakt has paused halfway. */
export function ContinueShelf({
  index,
  selected,
  onOpen,
}: {
  index: number;
  selected?: string;
  onOpen: Open;
}) {
  const entries = useContinueWatching();
  if (!entries.length) return null;
  return (
    <Shelf title="Continue watching" note={native ? undefined : "Demo progress"} index={index}>
      {entries.map((entry) => (
        <ContinueCard
          key={entry.media.id}
          entry={entry}
          selected={entry.media.id === selected}
          onOpen={onOpen}
        />
      ))}
    </Shelf>
  );
}

function watchlistNote({ ids, total, more }: Watchlist) {
  if (!native) return "Demo titles. Connect Trakt in the desktop app";
  return total > ids.length || more
    ? `Newest ${ids.length} of ${more ? "more than " : ""}${total}`
    : undefined;
}

/** How a new monitor checks: "MoviBox checks every 6 hours while it is running." */
const checksNote = (rule: Rule) =>
  native
    ? ` MoviBox checks ${scheduleSentence(rule)}${rule.scheduleMode === "manual" ? "" : " while it is running"}.`
    : " Preview only: nothing is searched or downloaded.";

function useQuickMonitor() {
  const preferences = useSlice("preferences");
  const rules = useSlice("rules");
  const [busy, setBusy] = useState("");
  const run = async (key: string, titles: Media[], existing: number) => {
    if (busy) return;
    setBusy(key);
    const { created, kept, error } = await createMonitors(titles, preferences, rules);
    setBusy("");
    const [first] = created;
    const had = existing + kept;
    const already = had ? ` ${count(had, "title")} already had a monitor.` : "";
    if (!first) {
      notify(
        error || `${titles.length === 1 ? titles[0]!.title : "Every title"} is already monitored.`,
        {
          label: "View monitors",
          run: () => navigate("monitoring"),
        },
      );
      return;
    }
    if (key !== "all") {
      notify(`Monitoring ${titles[0]!.title}.${checksNote(first)}`, {
        label: "Open monitor",
        run: () => navigate("monitoring", first.id),
      });
      return;
    }
    notify(
      error
        ? `Created ${created.length} of ${count(titles.length, "monitor")}.${already} ${error}`
        : `Created ${count(created.length, "monitor")}.${already}${checksNote(first)}`,
      { label: "View monitors", run: () => navigate("monitoring") },
    );
  };
  return { busy, run };
}

function WatchlistCard({
  media,
  rule,
  selected,
  owned,
  busy,
  disabled,
  onOpen,
  onMonitor,
}: {
  media: Media;
  rule?: Rule;
  selected: boolean;
  owned: boolean;
  busy: boolean;
  disabled: boolean;
  onOpen: Open;
  onMonitor: () => void;
}) {
  const state = rule && ruleState(rule, false);
  return (
    <div className="watchlist-card">
      <PosterCard
        media={media}
        selected={selected}
        owned={owned}
        subtitle={
          owned
            ? undefined
            : [media.year, media.kind === "movie" ? "Movie" : "Series"].filter(Boolean).join(" · ")
        }
        onOpen={onOpen}
      />
      {rule && state ? (
        <Button
          variant="ghost"
          aria-label={`${media.title} is already monitored: ${state.label}. Open the monitor`}
          title="Already monitored. Open the monitor"
          onClick={() => navigate("monitoring", rule.id)}
        >
          <i className={`dot ${state.dot ?? "idle"}`} />
          <span>{state.label}</span>
        </Button>
      ) : (
        <Button
          busy={busy}
          disabled={disabled}
          aria-label={`Monitor ${media.title}`}
          onClick={onMonitor}
        >
          {!busy && <Monitor size={14} />}
          Monitor
        </Button>
      )}
    </div>
  );
}

/** The user's Trakt watchlist, with a monitor one click away for each title. */
export function WatchlistShelf({
  index,
  selected,
  owned,
  onOpen,
}: {
  index: number;
  selected?: string;
  owned: Set<string>;
  onOpen: Open;
}) {
  const { watchlist } = useTraktLists();
  const rules = useSlice("rules");
  const monitor = useQuickMonitor();
  const [asking, setAsking] = useState(false);
  if (!watchlist?.ids.length) return null;
  const titles = watchlist.ids.map((id) => {
    const media = mediaById(id);
    const found = rulesFor(rules, media, mediaById);
    return { media, rule: found.find(isWatching) ?? found[0] };
  });
  const missing = titles.filter((item) => !item.rule).map((item) => item.media);
  const existing = titles.length - missing.length;
  const createAll = () => void monitor.run("all", missing, existing);
  return (
    <>
      <Shelf
        title="From your Trakt watchlist"
        note={watchlistNote(watchlist)}
        index={index}
        tools={
          <Button
            variant="ghost"
            className="shelf-tool"
            busy={monitor.busy === "all"}
            disabled={!!monitor.busy || !missing.length}
            onClick={() => (missing.length > askAbove ? setAsking(true) : createAll())}
          >
            {missing.length > 0 && monitor.busy !== "all" && <Plus size={13} />}
            {missing.length ? "Monitor all" : "All monitored"}
          </Button>
        }
      >
        {titles.map(({ media, rule }) => (
          <WatchlistCard
            key={media.id}
            media={media}
            rule={rule}
            selected={media.id === selected}
            owned={owned.has(media.id)}
            busy={monitor.busy === media.id}
            disabled={!!monitor.busy}
            onOpen={onOpen}
            onMonitor={() => void monitor.run(media.id, [media], 0)}
          />
        ))}
      </Shelf>
      <Presence>
        {asking && (
          <MonitorAll
            key="monitor-all"
            missing={missing.length}
            existing={existing}
            onConfirm={createAll}
            onClose={() => setAsking(false)}
          />
        )}
      </Presence>
    </>
  );
}

function MonitorAll({
  missing,
  existing,
  onConfirm,
  onClose,
}: {
  missing: number;
  existing: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { quality, language, folder, frequency, cron, timezone } = useSlice("preferences");
  return (
    <Modal
      size="compact"
      title={`Create ${count(missing, "monitor")}?`}
      description="Each watchlist title shown here gets its own monitor with your default settings."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            Create {count(missing, "monitor")}
          </Button>
        </>
      }
    >
      <p className="muted">
        {quality}, {language}, {worded(`saved to ${folder}`, "saved on this phone")}. A movie is
        downloaded when a release matches; a series gets its new episodes as they air, not the ones
        already out. MoviBox checks {scheduleSentence({ frequency, cron, timezone })} while it is
        running.
        {existing > 0 &&
          ` ${count(existing, "title")} already ${existing === 1 ? "has" : "have"} a monitor and will not change.`}
      </p>
    </Modal>
  );
}
