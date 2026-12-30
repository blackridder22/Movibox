import { native } from "./backend";
import { handheld, worded } from "./device";
import { runBackend } from "./store";
import { Presence } from "./motion";
import { useDeferredValue, useMemo, useState, type CSSProperties } from "react";
import { Folder, Search, Trash2 } from "./icons";
import {
  downloadsByFile,
  itemBadge,
  itemSubtitle,
  totalSize,
  type LibraryItem,
} from "./library-files";
import { LibraryInspector } from "./library-inspector";
import { LibrarySeries } from "./library-series";
import { StorageStrip } from "./library-storage";
import { mediaById } from "./model";
import { leaveTo, navigate } from "./routing";
import { StageBar } from "./stage";
import { demoHandoff, notify, setWatched, updateDemo, useSlice } from "./store";
import { PosterCard } from "./poster-grid";
import {
  ActionGroup,
  Banner,
  Button,
  Choice,
  Confirm,
  ContextActions,
  Drawer,
  Empty,
  Input,
  Tabs,
  type MenuAction,
} from "./ui";
import type { LibraryEntry } from "./types";
import "./library.css";

type Removal = {
  entries: LibraryEntry[];
  label: string;
  trash: boolean;
  markWatched: boolean;
};

const runFile = (action: "open" | "reveal", id: string | undefined, preview: string) => {
  if (!native) demoHandoff(preview);
  else if (id) void runBackend(`library.${action}`, { id }).catch(() => {});
};

export function Library({ detail }: { detail?: string }) {
  const library = useSlice("library");
  const history = useSlice("history");
  const watchStates = useSlice("watchStates");
  const scenario = useSlice("scenario");
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("Recently added");
  const [remove, setRemove] = useState<Removal | null>(null);
  const [openedAt] = useState(() => Date.now());
  const entry = library.find((file) => file.id === detail);
  const media = entry ? mediaById(entry.mediaId) : undefined;
  const allMissing = scenario === "storage-error";

  const mediaMap = useMemo(
    () => new Map(library.map((file) => [file.mediaId, mediaById(file.mediaId)])),
    [library],
  );
  const watchMap = useMemo(
    () =>
      new Map(
        watchStates.map((watchState) => [
          watchState.mediaId,
          {
            movie: Boolean(watchState.movieWatchedAt),
            episodes: new Set(watchState.episodes.map((item) => `${item.season}:${item.episode}`)),
          },
        ]),
      ),
    [watchStates],
  );
  const watchedEpisode = (mediaId: string, season: number, episode: number) =>
    watchMap.get(mediaId)?.episodes.has(`${season}:${episode}`) ?? false;
  const allFiles = useMemo(() => (scenario === "empty" ? [] : library), [library, scenario]);
  const watchedEntryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const file of allFiles) {
      const item = mediaMap.get(file.mediaId) ?? mediaById(file.mediaId);
      const watchState = watchMap.get(file.mediaId);
      const watched =
        item.kind === "movie"
          ? Boolean(watchState?.movie)
          : file.episodes.length > 0 &&
            file.episodes.every((episode) => watchState?.episodes.has(`${file.season}:${episode}`));
      if (watched) ids.add(file.id);
    }
    return ids;
  }, [allFiles, mediaMap, watchMap]);
  const watchedEntry = (file: LibraryEntry) => watchedEntryIds.has(file.id);
  const watchedFiles = useMemo(
    () => allFiles.filter((file) => watchedEntryIds.has(file.id)),
    [allFiles, watchedEntryIds],
  );
  const downloads = useMemo(() => downloadsByFile(library, history, native), [history, library]);
  // A movie file is its own card; the files of a series share one.
  const items = useMemo(() => {
    const cards = new Map<string, LibraryItem>();
    allFiles.forEach((file, order) => {
      const item = mediaMap.get(file.mediaId) ?? mediaById(file.mediaId);
      const key = item.kind === "series" ? file.mediaId : file.id;
      const addedAt = downloads.get(file.id)?.finishedAt ?? 0;
      const watched = watchedEntryIds.has(file.id);
      const card = cards.get(key);
      if (!card) {
        cards.set(key, { key, media: item, entries: [file], watched, addedAt, order });
        return;
      }
      card.entries.push(file);
      card.watched &&= watched;
      card.addedAt = Math.max(card.addedAt, addedAt);
      card.order = order;
    });
    return [...cards.values()];
  }, [allFiles, downloads, mediaMap, watchedEntryIds]);
  const movies = items.filter((item) => item.media.kind === "movie");
  const series = items.filter((item) => item.media.kind === "series");
  const normalizedQuery = useDeferredValue(query).trim().toLowerCase();
  const visible = useMemo(
    () =>
      items
        .filter(
          (item) =>
            (tab === "all" || tab === item.media.kind || (tab === "watched" && item.watched)) &&
            item.media.title.toLowerCase().includes(normalizedQuery),
        )
        .sort((a, b) =>
          sort === "Title A–Z"
            ? a.media.title.localeCompare(b.media.title)
            : b.addedAt - a.addedAt || b.order - a.order,
        ),
    [items, normalizedQuery, sort, tab],
  );

  const episodesForEntry = (file: LibraryEntry) =>
    file.episodes.length
      ? file.episodes
      : (mediaMap.get(file.mediaId)?.episodes ?? [])
          .filter((episode) => episode.season === file.season)
          .map((episode) => episode.episode);
  const markEntries = (entries: LibraryEntry[], watched: boolean) => {
    for (const file of entries) {
      const item = mediaMap.get(file.mediaId) ?? mediaById(file.mediaId);
      setWatched(
        item.kind === "movie"
          ? { mediaId: file.mediaId, watched }
          : {
              mediaId: file.mediaId,
              season: file.season,
              episodes: episodesForEntry(file),
              watched,
            },
      );
    }
    notify(watched ? "Marked watched." : "Marked unwatched.");
  };
  const requestRemoval = (
    entries: LibraryEntry[],
    label: string,
    trash: boolean,
    markWatched = false,
  ) => setRemove({ entries, label, trash, markWatched });
  const movieActions = ({ media: item, entries, watched }: LibraryItem): MenuAction[] => [
    { label: "Open file", run: () => runFile("open", entries[0]?.id, "Open file") },
    {
      label: watched ? "Mark unwatched" : "Mark watched",
      run: () => markEntries(entries, !watched),
    },
    {
      label: worded("Mark watched and move to Trash…", "Mark watched and delete file…"),
      run: () => requestRemoval(entries, item.title, true, true),
      danger: true,
    },
    {
      label: "Remove from Library",
      run: () => requestRemoval(entries, item.title, false),
      danger: true,
    },
  ];
  const seriesActions = ({ media: item, entries, watched }: LibraryItem): MenuAction[] => {
    const highest = Math.max(0, ...entries.map((file) => file.season));
    const next = [...new Set(item.episodes.map((episode) => episode.season))]
      .sort((a, b) => a - b)
      .find((value) => value > highest);
    return [
      {
        label: next ? `Download Season ${next}` : "Find missing episodes",
        run: () => navigate("discover", item.id, next ? { season: next } : undefined),
      },
      ...(!handheld
        ? [
            {
              label: "Open folder",
              run: () => runFile("reveal", entries[0]?.id, "Open series folder"),
            },
          ]
        : []),
      {
        label: watched ? "Mark unwatched" : "Mark watched",
        run: () => markEntries(entries, !watched),
      },
      {
        label: worded("Mark watched and move files to Trash…", "Mark watched and delete files…"),
        run: () => requestRemoval(entries, item.title, true, true),
        danger: true,
      },
      {
        label: "Remove from Library",
        run: () => requestRemoval(entries, item.title, false),
        danger: true,
      },
    ];
  };
  const openedSeries: LibraryItem | undefined =
    entry && media?.kind === "series"
      ? (series.find((item) => item.key === entry.mediaId) ?? {
          key: entry.mediaId,
          media,
          entries: library.filter((file) => file.mediaId === entry.mediaId),
          watched: false,
          addedAt: 0,
          order: 0,
        })
      : undefined;

  return (
    <>
      {entry && openedSeries ? (
        <LibrarySeries
          key={entry.id}
          entry={entry}
          media={openedSeries.media}
          entries={openedSeries.entries}
          actions={seriesActions(openedSeries)}
          watchedEpisode={watchedEpisode}
          watchedEntry={watchedEntry}
          onMark={markEntries}
          onRemove={requestRemoval}
        />
      ) : (
        <section key="library" className="page library-page">
          <StageBar title="Library">
            <Tabs
              segmented
              value={tab}
              onChange={setTab}
              items={[
                { value: "all", label: "All", count: items.length },
                { value: "movie", label: "Movies", count: movies.length },
                { value: "series", label: "Series", count: series.length },
                { value: "watched", label: "Watched", count: watchedFiles.length },
              ]}
            />
            <span className="spacer" />
            <div className="search-control library-find">
              <Search size={15} />
              <Input
                aria-label="Search library"
                placeholder="Search library"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <Choice
              className="sort-choice"
              label="Sort library"
              value={sort}
              options={["Recently added", "Title A–Z"]}
              onChange={setSort}
            />
            {!handheld && (
              <Button
                variant="ghost"
                aria-label="Open library folder"
                title="Open library folder"
                onClick={() =>
                  native
                    ? void runBackend("library.folder").catch(() => {})
                    : demoHandoff("Open library folder")
                }
              >
                <Folder size={15} />
                <span className="library-bar-label">Open library folder</span>
              </Button>
            )}
          </StageBar>
          {allFiles.length > 0 && (
            <StorageStrip
              movies={movies.flatMap((item) => item.entries)}
              series={series.flatMap((item) => item.entries)}
              titles={items.length}
            />
          )}
          {tab === "watched" && watchedFiles.length > 0 && (
            <Banner
              title={`${totalSize(watchedFiles).toFixed(1)} GB ready to clean up`}
              tone="success"
            >
              {worded(
                "Watched files remain playable until you move them to the system Trash. Their history stays in MoviBox.",
                "Watched files remain playable until you delete them from this phone. Their history stays in MoviBox.",
              )}
              <ActionGroup align="start">
                <Button
                  onClick={() => requestRemoval(watchedFiles, "all watched files", true, true)}
                >
                  <Trash2 size={15} />
                  {worded("Move watched files to Trash…", "Delete watched files…")}
                </Button>
              </ActionGroup>
            </Banner>
          )}
          {!visible.length ? (
            <Empty
              title={tab === "watched" ? "No watched downloads" : "Your library is waiting"}
              description={
                tab === "watched"
                  ? "Mark a movie or every episode in a downloaded file as watched to manage it here."
                  : "Downloaded movies and series will appear here."
              }
            >
              <Button variant="primary" onClick={() => navigate("discover")}>
                Discover titles
              </Button>
            </Empty>
          ) : (
            <div className="catalog-grid enter" style={{ "--i": 2 } as CSSProperties}>
              {visible.map((item) => {
                const id = item.entries[0]!.id;
                const view = () => navigate("library", id);
                const isMovie = item.media.kind === "movie";
                return (
                  <ContextActions
                    key={item.key}
                    items={[
                      { label: isMovie ? "View details" : "View series", run: view },
                      ...(isMovie ? movieActions(item) : seriesActions(item)),
                    ]}
                  >
                    <PosterCard
                      media={item.media}
                      selected={id === detail}
                      subtitle={itemSubtitle(item)}
                      badge={itemBadge(item, openedAt, allMissing)}
                      onOpen={view}
                    />
                  </ContextActions>
                );
              })}
            </div>
          )}
        </section>
      )}
      <Presence>
        {entry && media?.kind === "movie" && (
          <Drawer key="Drawer" bare title={media.title} onClose={() => leaveTo("library")}>
            <LibraryInspector
              entry={entry}
              media={media}
              download={downloads.get(entry.id)}
              missing={entry.missing || allMissing}
              watched={Boolean(watchMap.get(media.id)?.movie)}
              onWatched={() => markEntries([entry], !watchMap.get(media.id)?.movie)}
              onRemove={(trash, markWatched) =>
                requestRemoval([entry], media.title, trash, markWatched)
              }
              onClose={() => leaveTo("library")}
            />
          </Drawer>
        )}
      </Presence>
      <Presence>
        {remove && (
          <Confirm
            key="Confirm"
            title={
              remove.trash
                ? worded("Move files to Trash?", "Delete files from this phone?")
                : "Remove from Library?"
            }
            description={
              remove.trash
                ? worded(
                    `${remove.entries.length} file${remove.entries.length === 1 ? "" : "s"} for ${remove.label} will move to the system Trash. Download history stays available.${remove.markWatched ? " Monitoring will skip the watched content." : " Active monitoring may download it again."}`,
                    `${remove.entries.length} file${remove.entries.length === 1 ? "" : "s"} for ${remove.label} will be deleted from this phone and cannot be brought back. Download history stays available.${remove.markWatched ? " Monitoring will skip the watched content." : " Active monitoring may download it again."}`,
                  )
                : worded(
                    "This removes the Library record. The downloaded file stays exactly where it is.",
                    "This removes the Library record. The video stays on this phone and keeps taking up space. To free the space, delete the file instead.",
                  )
            }
            confirm={remove.trash ? worded("Move to Trash", "Delete") : "Remove entry"}
            onClose={() => setRemove(null)}
            onConfirm={async () => {
              if (native) {
                try {
                  await runBackend("library.removeMany", {
                    ids: remove.entries.map((file) => file.id),
                    trashFile: remove.trash,
                    markWatched: remove.markWatched,
                  });
                  setRemove(null);
                  navigate("library");
                } catch {
                  /* The backend error is already visible. */
                }
                return;
              }
              if (remove.markWatched) markEntries(remove.entries, true);
              const ids = new Set(remove.entries.map((file) => file.id));
              updateDemo((current) => ({
                ...current,
                library: current.library.filter((file) => !ids.has(file.id)),
              }));
              setRemove(null);
              navigate("library");
              notify(
                remove.trash
                  ? "Demo entries removed. No real files were touched."
                  : "Library entries removed. Local files kept.",
              );
            }}
          />
        )}
      </Presence>
    </>
  );
}
