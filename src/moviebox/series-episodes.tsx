import { statusLabel } from "./download-status";
import { Check } from "./icons";
import type { Job } from "./types";

export type Episode = { episode: number; title: string; released?: string };

type EpisodeState = { label: string; tag: string; dot?: string };

const settled = ["completed", "canceled"];

const unaired = (episode: Episode) =>
  !!episode.released && Date.parse(episode.released) > Date.now();

function episodeState(episode: Episode, owned: boolean, jobs: Job[]): EpisodeState {
  if (owned) return { label: "In library", tag: "" };
  const job = jobs.find(
    (item) => !settled.includes(item.status) && item.episodes.includes(episode.episode),
  );
  if (job?.status === "active") return { label: "Downloading", tag: "tag-primary", dot: "" };
  if (job?.status === "failed") return { label: "Failed", tag: "tag-error", dot: "error" };
  if (job) return { label: statusLabel(job.status), tag: "", dot: "idle" };
  if (unaired(episode)) return { label: "Not aired yet", tag: "" };
  return { label: "Not downloaded", tag: "" };
}

// A date without a time of day is a calendar date: read in local time it could show the day before.
function airDate(released?: string) {
  const time = Date.parse(released ?? "");
  if (Number.isNaN(time)) return "";
  return new Date(time).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: /T(?!00:00)/.test(released!) ? undefined : "UTC",
  });
}

/**
 * One season's episodes. A row toggles its episode; episodes already in the library do not.
 * "Sources" beside an aired episode lists every release found for it.
 */
export function EpisodeTable({
  label,
  episodes,
  owned,
  chosen,
  jobs,
  onToggle,
  onSources,
}: {
  label: string;
  episodes: Episode[];
  owned: number[];
  chosen: number[];
  /** Downloads of this season. */
  jobs: Job[];
  onToggle: (episode: number) => void;
  onSources: (episode: Episode) => void;
}) {
  if (!episodes.length)
    return <p className="episode-table-empty">No episodes are listed for this season yet.</p>;
  return (
    <div className="episode-table" role="group" aria-label={`${label} episodes`}>
      {episodes.map((item) => {
        const here = owned.includes(item.episode);
        const state = episodeState(item, here, jobs);
        const date = airDate(item.released);
        const checked = chosen.includes(item.episode);
        const content = (
          <>
            <i className={`episode-check ${here ? "done" : ""}`} aria-hidden="true">
              {(here || checked) && <Check size={12} weight="bold" />}
            </i>
            <span className="episode-code">E{item.episode}</span>
            <span className="episode-name">
              <b>{item.title}</b>
              {date && <em>{date}</em>}
            </span>
            <span className={`tag ${state.tag}`}>
              {state.dot !== undefined && <i className={`dot ${state.dot}`} />}
              {state.label}
            </span>
          </>
        );
        return here ? (
          <div key={item.episode} className="dim">
            <div className="episode-pick">{content}</div>
          </div>
        ) : (
          <div key={item.episode} className={checked ? "checked" : ""}>
            <button
              type="button"
              role="checkbox"
              className="episode-pick"
              aria-checked={checked}
              onClick={() => onToggle(item.episode)}
            >
              {content}
            </button>
            {!unaired(item) && (
              <button
                type="button"
                className="episode-sources"
                aria-label={`Choose a source for episode ${item.episode}`}
                onClick={() => onSources(item)}
              >
                Sources
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
