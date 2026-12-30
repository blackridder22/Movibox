import { useState, type CSSProperties } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { native } from "./backend";
import { handheld, worded } from "./device";
import { Check, ChevronRight, Download, Folder, Play, Trash2 } from "./icons";
import { amount, countLabel, episodeCount, resolution, totalSize } from "./library-files";
import { usePhone } from "./phone";
import { navigate } from "./routing";
import { demoHandoff, runBackend, setWatched } from "./store";
import { FindSubtitles, SubtitleStatus } from "./subtitles";
import { HistoryButtons, TitleMeta } from "./title-details";
import {
  ActionGroup,
  Actions,
  Banner,
  Button,
  Choice,
  ContextActions,
  type MenuAction,
} from "./ui";
import type { LibraryEntry, Media } from "./types";

type RequestRemoval = (
  entries: LibraryEntry[],
  label: string,
  trash: boolean,
  markWatched?: boolean,
) => void;

const openFile = (id: string | undefined, preview: string) => {
  if (!native) demoHandoff(preview);
  else if (id) void runBackend("library.open", { id }).catch(() => {});
};

/** One series in the library: its seasons, which episodes are here, and their files. */
export function LibrarySeries({
  entry,
  media,
  entries,
  actions,
  watchedEpisode,
  watchedEntry,
  onMark,
  onRemove,
}: {
  entry: LibraryEntry;
  media: Media;
  /** Every file of this series, whatever the season. */
  entries: LibraryEntry[];
  actions: MenuAction[];
  watchedEpisode: (mediaId: string, season: number, episode: number) => boolean;
  watchedEntry: (file: LibraryEntry) => boolean;
  onMark: (entries: LibraryEntry[], watched: boolean) => void;
  onRemove: RequestRemoval;
}) {
  const phone = usePhone();
  const [season, setSeason] = useState(`Season ${entry.season ?? 1}`);
  const seasonNumber = Number(season.replace("Season ", ""));
  const seasonEntries = entries.filter((file) => file.season === seasonNumber);
  const seasonWatched = seasonEntries.length > 0 && seasonEntries.every(watchedEntry);
  const episodeFiles = new Map<number, LibraryEntry>();
  for (const file of seasonEntries)
    for (const episode of file.episodes) if (!file.missing) episodeFiles.set(episode, file);
  const episodeRows = native
    ? media.episodes.filter((episode) => episode.season === seasonNumber)
    : Array.from({ length: media.episodes.length || 8 }, (_, index) => ({
        episode: index + 1,
        title: media.episodes[index]?.title ?? `Episode ${index + 1}`,
      }));
  const availableSeasons = [
    ...new Set([
      ...media.episodes.map((episode) => episode.season),
      ...entries.map((file) => file.season),
      ...(!native ? [1, 2, ...(media.id === "dark" ? [3] : [])] : []),
    ]),
  ]
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  const highestDownloadedSeason = Math.max(0, ...entries.map((file) => file.season));
  const nextSeason = availableSeasons.find((value) => value > highestDownloadedSeason);
  const openNextUnwatched = () => {
    const next = episodeRows.find(
      (episode) =>
        episodeFiles.has(episode.episode) &&
        !watchedEpisode(media.id, seasonNumber, episode.episode),
    );
    const file = next
      ? episodeFiles.get(next.episode)
      : seasonEntries.find((candidate) => !candidate.missing);
    openFile(file?.id, "Open next episode");
  };
  const revealSeason = () => {
    const file = seasonEntries[0];
    if (!native) demoHandoff("Open series folder");
    else if (file) void runBackend("library.reveal", { id: file.id }).catch(() => {});
  };
  return (
    <section className="page title-page">
      <header className="stage-bar library-bar">
        <HistoryButtons />
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href="#/library">Library</a>
          <ChevronRight size={13} />
          <span aria-current="page">{media.title}</span>
        </nav>
        <span className="spacer" />
        {nextSeason && (
          <Button
            variant="ghost"
            aria-label={`Download Season ${nextSeason}`}
            onClick={() => navigate("discover", media.id, { season: nextSeason })}
          >
            <Download size={15} />
            <span className="library-bar-label">Download Season {nextSeason}</span>
          </Button>
        )}
        {!handheld && (
          <Button variant="ghost" aria-label="Show series folder" onClick={revealSeason}>
            <Folder size={15} />
            <span className="library-bar-label">Show series folder</span>
          </Button>
        )}
        <Actions label={`Library actions for ${media.title}`} items={actions} />
      </header>
      <div className="title-hero enter">
        <TitleArt key={media.id} media={media} />
        <img className="title-hero-poster" src={media.poster} alt="" />
        <div className="title-hero-copy">
          <TitleMark media={media} />
          <TitleMeta media={media} lead="Series" />
          <div className="row">
            <span className="tag tag-dark">
              {countLabel(episodeCount(entries), "episode")} in your library
            </span>
            {totalSize(entries) > 0 && (
              <span className="tag tag-dark">{amount(totalSize(entries))}</span>
            )}
          </div>
        </div>
      </div>
      <section
        className="title-section enter"
        aria-label="Episodes"
        style={{ "--i": 1 } as CSSProperties}
      >
        <div className="toolbar">
          <Choice
            label="Library season"
            value={season}
            options={availableSeasons.map((value) => `Season ${value}`)}
            onChange={setSeason}
          />
          <span className="spacer" />
          <ActionGroup>
            <Button onClick={() => navigate("discover", media.id, { season: seasonNumber })}>
              Find missing episodes
            </Button>
            <Button
              variant="primary"
              disabled={!seasonEntries.some((file) => !file.missing)}
              onClick={openNextUnwatched}
            >
              <Play size={15} />
              Open next unwatched
            </Button>
          </ActionGroup>
        </div>
        <Banner title="Your local episodes">
          {native
            ? worded(
                `Available episodes are verified against the files on disk. ${phone ? "Each episode's menu holds its" : "Right-click any episode for"} watch controls.`,
                "Available episodes are checked against the files on this phone. Each episode's menu holds its watch controls.",
              )
            : "These are demo entries; file actions do not access your disk."}
        </Banner>
        <div>
          {episodeRows.map((episode) => {
            const file = native ? episodeFiles.get(episode.episode) : entry;
            const exists = native
              ? Boolean(file)
              : seasonNumber === entry.season && entry.episodes.includes(episode.episode);
            const watched = watchedEpisode(media.id, seasonNumber, episode.episode);
            const open = () => openFile(file?.id, "Open episode");
            const items: MenuAction[] = [
              {
                label: watched ? "Mark episode unwatched" : "Mark episode watched",
                run: () =>
                  setWatched({
                    mediaId: media.id,
                    season: seasonNumber,
                    episodes: [episode.episode],
                    watched: !watched,
                  }),
              },
              { label: "Open episode", disabled: !exists, run: open },
            ];
            return (
              <ContextActions key={`${seasonNumber}-${episode.episode}`} items={items}>
                <EpisodeRow
                  number={episode.episode}
                  title={episode.title}
                  file={exists ? file : undefined}
                  subtitles={file?.subtitles}
                  watched={watched}
                  actions={phone || handheld ? items : undefined}
                  onOpen={open}
                />
              </ContextActions>
            );
          })}
        </div>
      </section>
      <ActionGroup align="between">
        <Button
          disabled={!seasonEntries.length}
          onClick={() => onMark(seasonEntries, !seasonWatched)}
        >
          <Check size={15} />
          {seasonWatched ? "Mark season unwatched" : "Mark season watched"}
        </Button>
        <ActionGroup>
          <Button
            disabled={!seasonEntries.length}
            onClick={() => onRemove(seasonEntries, `${media.title} · ${season}`, false)}
          >
            Remove season from Library
          </Button>
          <Button
            variant="ghost"
            disabled={!seasonEntries.length}
            onClick={() => onRemove(seasonEntries, `${media.title} · ${season}`, true, true)}
          >
            <Trash2 size={15} />
            {worded("Watched & move to Trash…", "Watched & delete files…")}
          </Button>
        </ActionGroup>
      </ActionGroup>
    </section>
  );
}

function EpisodeRow({
  number,
  title,
  file,
  subtitles,
  watched,
  actions,
  onOpen,
}: {
  number: number;
  title: string;
  /** The file on disk, when this episode has one. */
  file?: LibraryEntry;
  subtitles: LibraryEntry["subtitles"];
  watched: boolean;
  /** The context menu's actions as a visible menu, for screens without a right-click. */
  actions?: MenuAction[];
  onOpen: () => void;
}) {
  return (
    <div className={`library-episode ${watched ? "watched" : ""}`}>
      <span className="library-episode-number mono">{String(number).padStart(2, "0")}</span>
      <div className="library-episode-copy">
        <strong>{title}</strong>
        {file && <small title={file.quality}>{resolution(file)}</small>}
        {!!subtitles?.length && (
          <div className="library-episode-subtitles">
            <SubtitleStatus subtitles={subtitles} />
          </div>
        )}
      </div>
      <small className={watched ? "success" : file ? "muted" : "warning"}>
        {watched ? "Watched" : file ? "In library" : "Missing"}
      </small>
      <ActionGroup>
        {file && <FindSubtitles target="library" id={file.id} label="Subtitles" />}
        <Button
          variant="ghost"
          disabled={!file}
          aria-label={`Open episode ${number}`}
          title={worded(
            "Open this episode in your default media player",
            "Open this episode in a player app",
          )}
          onClick={onOpen}
        >
          <Play size={15} />
        </Button>
        {actions && <Actions label={`Actions for episode ${number}`} items={actions} />}
      </ActionGroup>
    </div>
  );
}
