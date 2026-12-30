import "./subtitles.css";
import { useEffect, useState } from "react";
import { backend, native } from "./backend";
import { handheld, worded } from "./device";
import { Check, RefreshCw, Trash2, Upload } from "./icons";
import { navigate } from "./routing";
import { refreshBackend, useSlice } from "./store";
import { demoRemove, demoSubtitleSearch, demoUse } from "./subtitle-demo";
import {
  candidateFlags,
  matchLabel,
  matchNote,
  maxSubtitleLanguages,
  nextCandidate,
  sourceSummary,
  startLanguages,
  subtitleLanguageCodes,
  languageName,
  toggleLanguage,
  type SubtitleCandidate,
  type SubtitleLanguageResult,
  type SubtitleSearch,
} from "./subtitle-search";
import { ActionGroup, Banner, Button, Modal } from "./ui";

type Note = { tone: "success" | "error" | "info"; text: string };
type Saved = { file: string; convertedFrom?: string | null; replaced?: boolean };

const previewNote: Note = {
  tone: "info",
  text: "Preview only. Nothing was downloaded, saved or moved to the Trash; the desktop app does this for real.",
};

function savedNote(name: string, saved: Saved, loose: boolean, imported = false): Note {
  return {
    tone: "success",
    text: [
      `${name} subtitle ${imported ? "imported" : "saved"} beside the video as ${saved.file}.`,
      saved.replaced &&
        worded(
          "The one it replaces is in the Trash.",
          "The one it replaces was deleted from this phone.",
        ),
      saved.convertedFrom && `Converted from ${saved.convertedFrom} so every player can read it.`,
      loose && "It was not made for this exact file, so check the timing in your player.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/**
 * Find subtitles for one downloaded video: what is saved now, what each source offers, and the
 * choice between them. Automatic subtitles do not depend on this; it is for checking and
 * correcting.
 */
export function SubtitlePanel({
  id,
  label,
  series = false,
  language,
  onClose,
}: {
  /** The download this video came from; a Library file carries the same id. */
  id: string;
  label?: string;
  series?: boolean;
  /** The language to start on, when the panel is opened about one; otherwise the user's own. */
  language?: string;
  onClose: () => void;
}) {
  const preferences = useSlice("preferences");
  // A new object asks again, also for the same languages.
  const [query, setQuery] = useState(() => ({
    languages: startLanguages(language ?? preferences.subtitleLanguage),
  }));
  const [search, setSearch] = useState<SubtitleSearch | null>(null);
  const [settled, setSettled] = useState<{ query: typeof query; error: string } | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState("");
  const [removing, setRemoving] = useState("");
  const { languages } = query;
  const searching = settled?.query !== query;
  const error = searching ? "" : (settled?.error ?? "");
  const searchAgain = () => setQuery((current) => ({ languages: current.languages }));

  useEffect(() => {
    let live = true;
    const request = native
      ? (backend("subtitles.search", {
          target: "job",
          id,
          languages: query.languages,
        }) as Promise<SubtitleSearch>)
      : Promise.resolve(demoSubtitleSearch(label ?? "Sample video", query.languages, series));
    request.then(
      (found) => {
        if (!live) return;
        // What was tried in the preview stays as it was when a language is added.
        setSearch((shown) =>
          native
            ? found
            : {
                ...found,
                languages: found.languages.map(
                  (result) =>
                    shown?.languages.find((kept) => kept.language === result.language) ?? result,
                ),
              },
        );
        setSettled({ query, error: "" });
      },
      (problem: Error) => {
        if (live) setSettled({ query, error: problem.message });
      },
    );
    return () => {
      live = false;
    };
  }, [id, label, series, query]);

  const act = async (key: string, run: () => Promise<Note>, preview: () => void) => {
    setBusy(key);
    setNote(null);
    setRemoving("");
    try {
      if (!native) {
        preview();
        setNote(previewNote);
        return;
      }
      setNote(await run());
      void refreshBackend(true).catch(() => {});
      searchAgain();
    } catch (problem) {
      setNote({ tone: "error", text: (problem as Error).message });
    } finally {
      setBusy("");
    }
  };

  const use = (result: SubtitleLanguageResult, candidate: SubtitleCandidate) =>
    act(
      candidate.id,
      async () =>
        savedNote(
          result.name,
          (await backend("subtitles.save", {
            target: "job",
            id,
            language: result.language,
            candidate: candidate.id,
            replace: !!result.current,
          })) as Saved,
          candidate.match === "title",
        ),
      () => setSearch((shown) => shown && demoUse(shown, result.language, candidate.id)),
    );

  const remove = (result: SubtitleLanguageResult) =>
    act(
      `remove:${result.language}`,
      async () => {
        await backend("subtitles.remove", { target: "job", id, language: result.language });
        return {
          tone: "success",
          text: worded(
            `${result.name} subtitle moved to the Trash. MoviBox will not fetch another one for this video unless you choose one here.`,
            `${result.name} subtitle deleted from this phone. MoviBox will not fetch another one for this video unless you choose one here.`,
          ),
        };
      },
      () => setSearch((shown) => shown && demoRemove(shown, result.language)),
    );

  const importFile = (result: SubtitleLanguageResult) =>
    act(
      `import:${result.language}`,
      async () => {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const chosen = await open({
          multiple: false,
          directory: false,
          // Android would gray out the subtitle types it does not know.
          filters: handheld
            ? undefined
            : [{ name: "Subtitles", extensions: ["srt", "vtt", "ass", "ssa", "zip"] }],
        });
        if (typeof chosen !== "string") return { tone: "info", text: "No file was chosen." };
        return savedNote(
          result.name,
          (await backend("subtitles.import", {
            target: "job",
            id,
            language: result.language,
            path: chosen,
            replace: !!result.current,
          })) as Saved,
          false,
          true,
        );
      },
      () => {},
    );

  const video = search?.video;
  const blocked = search?.problems.find((problem) => problem.code === "file_missing");
  const noSource = search?.problems.find((problem) => problem.code === "no_source");
  const noProbe = search?.problems.find((problem) => problem.code === "no_probe");
  return (
    <Modal
      wide
      title="Find subtitles"
      description={
        video
          ? `${video.label}${video.episodes.length ? ` · Season ${video.season ?? 1}, episode ${video.episodes.join(" and ")}` : ""}`
          : label
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <Button disabled={!!busy} onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="subtitle-panel">
        {video && (
          <p className="subtitle-panel-file mono" title={video.file}>
            {video.file}
          </p>
        )}
        <div className="subtitle-panel-languages" role="group" aria-label="Subtitle languages">
          {subtitleLanguageCodes.map((code) => {
            const selected = languages.includes(code);
            return (
              <button
                key={code}
                type="button"
                className={`chip ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                disabled={
                  !!busy ||
                  (selected ? languages.length === 1 : languages.length >= maxSubtitleLanguages)
                }
                onClick={() =>
                  setQuery((current) => ({ languages: toggleLanguage(current.languages, code) }))
                }
              >
                {selected && <Check size={13} />}
                {languageName(code)}
              </button>
            );
          })}
          <Button
            variant="ghost"
            disabled={searching || !!busy}
            busy={searching}
            onClick={searchAgain}
          >
            <RefreshCw size={14} />
            Search again
          </Button>
        </div>
        {!native && (
          <Banner title="Preview only">
            These are sample results. The desktop app asks your subtitle sources and saves what you
            choose beside the video.
          </Banner>
        )}
        {note && (
          <p
            className={`subtitle-note ${note.tone}`}
            role={note.tone === "error" ? "alert" : "status"}
          >
            {note.text}
          </p>
        )}
        {error && (
          <Banner tone="error" title="The search did not finish">
            <p role="alert">{error}</p>
          </Banner>
        )}
        {blocked && (
          <Banner tone="warning" title="The video file is missing">
            <p>{blocked.message}</p>
            <ActionGroup align="start">
              <Button
                onClick={() => {
                  onClose();
                  navigate("library", id);
                }}
              >
                Find it in Library
              </Button>
            </ActionGroup>
          </Banner>
        )}
        {noSource && (
          <Banner tone="warning" title="No subtitle source is connected">
            <p>
              {noSource.message}{" "}
              {worded(
                "You can still import a subtitle file from this computer below.",
                "You can still import a subtitle file from this phone below.",
              )}
            </p>
            <ActionGroup align="start">
              <Button
                onClick={() => {
                  onClose();
                  navigate("settings", "Subtitles");
                }}
              >
                Open Subtitles settings
              </Button>
              <Button
                onClick={() => {
                  onClose();
                  navigate("settings", "Sources & add-ons");
                }}
              >
                Open Sources & add-ons
              </Button>
            </ActionGroup>
          </Banner>
        )}
        {!!search?.sources.length && (
          <ul className="subtitle-sources" aria-label="What each source answered">
            {search.sources.map((source) => (
              <li
                key={source.id}
                className={
                  source.state === "failed" || source.state === "skipped" ? "warning" : undefined
                }
              >
                {sourceSummary(source)}
              </li>
            ))}
          </ul>
        )}
        {searching && !search && (
          <p className="muted" role="status">
            Asking your subtitle sources…
          </p>
        )}
        {!blocked &&
          search?.languages.map((result) => (
            <LanguageResult
              key={result.language}
              result={result}
              series={search.video.series}
              busy={busy}
              stale={searching}
              removing={removing === result.language}
              onUse={(candidate) => void use(result, candidate)}
              onAskRemove={(asking) => setRemoving(asking ? result.language : "")}
              onRemove={() => void remove(result)}
              onImport={() => void importFile(result)}
            />
          ))}
        {noProbe && <p className="muted subtitle-panel-foot">{noProbe.message}</p>}
      </div>
    </Modal>
  );
}

function LanguageResult({
  result,
  series,
  busy,
  stale,
  removing,
  onUse,
  onAskRemove,
  onRemove,
  onImport,
}: {
  result: SubtitleLanguageResult;
  series: boolean;
  busy: string;
  /** A new search is running, so these rows are about to be replaced. */
  stale: boolean;
  removing: boolean;
  onUse: (candidate: SubtitleCandidate) => void;
  onAskRemove: (asking: boolean) => void;
  onRemove: () => void;
  onImport: () => void;
}) {
  const { current, name } = result;
  const next = nextCandidate(result);
  const locked = !!busy || stale;
  return (
    <section className="subtitle-language" aria-label={`${name} subtitles`}>
      <header>
        <h3>{name}</h3>
        <span className="muted">
          {result.total === 0
            ? "Nothing found"
            : result.total > result.candidates.length
              ? `Best ${result.candidates.length} of ${result.total} found`
              : `${result.total} found`}
        </span>
      </header>
      <div className={`subtitle-current ${current ? "saved" : ""}`}>
        <div>
          <strong>
            {current
              ? `Saved now: ${current.file}`
              : result.embedded
                ? `This video already has ${name} subtitles inside it`
                : `No ${name} subtitle is saved for this video`}
          </strong>
          {current && (
            <small>
              {[
                current.origin ? `From ${current.origin}` : "Not saved by MoviBox",
                current.match && matchLabel(current.match, series),
                current.origin && (current.manual ? "chosen by you" : "picked automatically"),
                result.embedded && "the video also has its own",
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          )}
        </div>
        {removing ? (
          <ActionGroup align="start">
            <span className="muted">
              {worded(
                `Move it to the Trash and stop fetching ${name} subtitles for this video?`,
                `Delete it from this phone and stop fetching ${name} subtitles for this video? It cannot be brought back.`,
              )}
            </span>
            <Button
              disabled={locked}
              busy={busy === `remove:${result.language}`}
              onClick={onRemove}
            >
              <Trash2 size={14} />
              {worded("Move to Trash", "Delete")}
            </Button>
            <Button variant="ghost" disabled={locked} onClick={() => onAskRemove(false)}>
              Keep it
            </Button>
          </ActionGroup>
        ) : (
          <ActionGroup align="start">
            {current && (
              <Button
                disabled={locked || !next}
                busy={!!next && busy === next.id}
                title={
                  next
                    ? worded(
                        "Saves the next best subtitle; this one goes to the Trash",
                        "Saves the next best subtitle; this one is deleted from this phone",
                      )
                    : "There is no other subtitle to try"
                }
                onClick={() => next && onUse(next)}
              >
                <RefreshCw size={14} />
                Try another
              </Button>
            )}
            <Button
              disabled={locked}
              busy={busy === `import:${result.language}`}
              onClick={onImport}
            >
              <Upload size={14} />
              Import file…
            </Button>
            {current && (
              <Button variant="ghost" disabled={locked} onClick={() => onAskRemove(true)}>
                <Trash2 size={14} />
                Remove
              </Button>
            )}
          </ActionGroup>
        )}
      </div>
      {!!result.candidates.length && (
        <ul className="subtitle-candidates">
          {result.candidates.map((candidate) => (
            <li key={candidate.id} className={candidate.current ? "current" : undefined}>
              <div className="subtitle-candidate-main">
                <span className="mono subtitle-candidate-release">
                  {candidate.release || "Release not named"}
                </span>
                <span className="subtitle-candidate-tags">
                  <span
                    className={`tag ${candidate.match === "title" ? "" : "tag-primary"}`}
                    title={matchNote(candidate.match, series)}
                  >
                    {matchLabel(candidate.match, series)}
                  </span>
                  <span className="muted">{candidate.origin.name}</span>
                  {candidateFlags(candidate).map((flag) => (
                    <span
                      key={flag.label}
                      className={`tag ${flag.tone === "warning" ? "tag-warning" : ""}`}
                      title={flag.note}
                    >
                      {flag.label}
                    </span>
                  ))}
                </span>
              </div>
              {candidate.current ? (
                <span className="tag tag-primary">
                  <Check size={12} />
                  In use
                </span>
              ) : (
                <Button
                  disabled={locked}
                  busy={busy === candidate.id}
                  aria-label={`Use ${candidate.release || "this subtitle"} from ${candidate.origin.name}`}
                  onClick={() => onUse(candidate)}
                >
                  {current ? "Use this instead" : "Use this"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
