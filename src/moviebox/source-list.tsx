import "./source-list.css";
import { useState, type KeyboardEvent } from "react";
import { LogsDialog } from "./activity";
import { native } from "./backend";
import { LoaderCircle } from "./icons";
import { Presence } from "./motion";
import { navigate } from "./routing";
import {
  failureLine,
  fromOrigin,
  originCounts,
  originKind,
  originNotes,
  sizeLabel,
  sortSources,
  sourceSorts,
  type SourceSearchReport,
  type SourceSort,
  type SourceView,
} from "./source-rows";
import type { SourceDownload } from "./title-download";
import { ActionGroup, Banner, Button, Choice } from "./ui";

// A cinema recording is already marked as one; the same words are not repeated as the reason.
const whyNot = (row: SourceView) =>
  row.cinema && /^cinema recording$/i.test(row.fitNote) ? "" : row.fitNote;

const seedersLabel = (seeders: number) =>
  `${seeders.toLocaleString("en-US")} seeder${seeders === 1 ? "" : "s"}`;

/** Ready on the debrid account, or prepared there first. */
export function StateTag({ row }: { row: SourceView }) {
  if (row.state === "checking")
    return (
      <span className="tag" title="Asking your debrid account whether it already has this release">
        <LoaderCircle className="spin" size={11} aria-hidden="true" />
        {row.stateLabel}
      </span>
    );
  const tone = row.state === "ready" || row.state === "direct" ? "tag-primary" : "tag-warning";
  const dot = row.state === "ready" || row.state === "direct" ? "" : "warning";
  return (
    <span className={`tag ${row.blocked ? "tag-error" : tone}`}>
      <i className={`dot ${row.blocked ? "error" : dot}`} />
      {row.stateLabel}
    </span>
  );
}

/** The chosen release in full: what it is, where it came from and where it stands. */
export function SourceCard({ row }: { row: SourceView }) {
  return (
    <div className="source-card">
      <div className="source-card-top">
        <strong>{row.headline}</strong>
        <StateTag row={row} />
      </div>
      <div className="source-card-sub">
        {[row.audio, sizeLabel(row.size), row.seeders !== null && seedersLabel(row.seeders)]
          .filter(Boolean)
          .join(" · ")}
      </div>
      <div className="source-card-from">
        From {row.origin.name}
        {row.listed && ` · Listed ${row.listed}`}
        {row.group && ` · Group ${row.group}`}
        {row.pack && " · Season pack"}
      </div>
      {row.releaseTitle && (
        <div className="source-card-title mono" title={row.releaseTitle}>
          {row.releaseTitle}
        </div>
      )}
      {row.cinema && (
        <small className="warning">
          Filmed in a cinema or copied before release. Expect poor picture and sound.
          {row.fitNote && !whyNot(row) && " A monitor would skip this release."}
        </small>
      )}
      {whyNot(row) && (
        <small className="warning">{whyNot(row)}. A monitor would skip this release.</small>
      )}
      {row.availability && (
        <small className={row.blocked ? "warning" : "muted"}>{row.availability}</small>
      )}
    </div>
  );
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]"));
  const next =
    rows[
      rows.indexOf(document.activeElement as HTMLButtonElement) +
        (event.key === "ArrowDown" ? 1 : -1)
    ];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/**
 * Every release found, one row each. Chips show which add-on or indexer the results came from
 * and narrow the list to one of them; the order is the user's best match unless they pick another.
 */
export function SourceList({
  rows,
  chosen,
  onChoose,
  label = "Download source",
  limit,
}: {
  rows: SourceView[];
  chosen?: string;
  onChoose: (id: string) => void;
  label?: string;
  /** Show only this many rows until the user asks for all of them. */
  limit?: number;
}) {
  const [sort, setSort] = useState<SourceSort>("Best match");
  const [origin, setOrigin] = useState("");
  const [all, setAll] = useState(false);
  const origins = originCounts(rows);
  const active = origins.some((item) => item.id === origin) ? origin : "";
  const listed = sortSources(fromOrigin(rows, active), sort);
  const shown = limit && !all ? listed.slice(0, limit) : listed;
  return (
    <div className="source-browser">
      <div className="source-tools">
        {origins.length > 1 ? (
          <div className="source-origins" role="group" aria-label="Show results from">
            <button
              className={`chip ${active ? "" : "selected"}`}
              aria-pressed={!active}
              onClick={() => setOrigin("")}
            >
              All
              <span className="count">{rows.length}</span>
            </button>
            {origins.map((item) => (
              <button
                key={item.id}
                className={`chip ${active === item.id ? "selected" : ""}`}
                aria-pressed={active === item.id}
                title={`${originKind(item.kind)} · ${item.ready} ready of ${item.count}`}
                onClick={() => setOrigin(active === item.id ? "" : item.id)}
              >
                {item.name}
                <span className="count">{item.count}</span>
              </button>
            ))}
          </div>
        ) : (
          <span className="source-origins source-origin-only">
            {origins[0] && `All from ${origins[0].name}`}
          </span>
        )}
        <Choice
          label="Sort sources"
          className="chip"
          value={sort}
          options={[...sourceSorts]}
          onChange={(value) => setSort(value as SourceSort)}
        />
      </div>
      <div className="source-list" role="radiogroup" aria-label={label} onKeyDown={moveFocus}>
        {shown.map((row) => (
          <button
            key={row.id}
            type="button"
            role="radio"
            aria-checked={row.id === chosen}
            className={`source-item ${row.id === chosen ? "selected" : ""} ${row.fits && !row.blocked ? "" : "off"}`}
            onClick={() => onChoose(row.id)}
          >
            <i className="source-item-radio" />
            <span className="source-item-main">
              <span className="source-item-top">
                <b>{row.headline}</b>
                <span>{row.audio}</span>
                {row.best && (
                  <span
                    className="tag tag-primary"
                    title="Deadeye's pick: the best release for the quality, audio and size you asked for"
                  >
                    Deadeye pick
                  </span>
                )}
                {row.cinema && <span className="tag tag-warning">Cinema recording</span>}
                {row.pack && <span className="tag">Season pack</span>}
                {row.listed && (
                  <span
                    className="tag"
                    title={`${row.origin.name} listed this ${row.listed}. It is shown from that search.`}
                  >
                    Listed {row.listed}
                  </span>
                )}
              </span>
              {row.releaseTitle && (
                <span className="source-item-title mono" title={row.releaseTitle}>
                  {row.releaseTitle}
                </span>
              )}
              {(row.blocked ? row.availability : whyNot(row)) && (
                <span className="source-item-why">
                  {row.blocked ? row.availability : whyNot(row)}
                </span>
              )}
            </span>
            <span className="source-item-side">
              <span className="tag" title={originKind(row.origin.kind)}>
                {row.origin.name}
              </span>
              {row.group && <span className="source-item-fact source-item-group">{row.group}</span>}
              {row.seeders !== null && (
                <span className="source-item-fact mono">{seedersLabel(row.seeders)}</span>
              )}
              <em className="mono">{sizeLabel(row.size)}</em>
              <StateTag row={row} />
            </span>
          </button>
        ))}
      </div>
      {limit !== undefined && listed.length > limit && (
        <button className="source-more" onClick={() => setAll((value) => !value)}>
          {all ? "Show fewer" : `Show all ${listed.length}`}
        </button>
      )}
    </div>
  );
}

/** While searching, and when a search ends with nothing to choose from: what happened and what to do. */
export function SourceStatus({
  download,
  onMonitor,
}: {
  download: SourceDownload;
  onMonitor?: () => void;
}) {
  const { search, problem } = download;
  if (search.loading)
    return (
      <Banner title="Deadeye is searching your sources…">
        {search.asking || "Asking your add-ons and indexers for this title."}
      </Banner>
    );
  // Releases are already listed; this says who has not answered yet.
  if (search.asking)
    return (
      <p className="source-progress" role="status">
        <LoaderCircle className="spin" size={13} aria-hidden="true" />
        {search.asking}
      </p>
    );
  if (!problem) return null;
  return (
    <Banner title={problem.title} tone={problem.kind === "failed" ? "error" : "warning"}>
      <p>{problem.text}</p>
      <ActionGroup align="start">
        {problem.kind === "no-source" ? (
          <Button onClick={() => navigate("settings", "Sources & add-ons")}>Add a source</Button>
        ) : (
          native && <Button onClick={search.retry}>Search again</Button>
        )}
        {problem.kind === "failed" && (
          <Button variant="ghost" onClick={() => navigate("settings", "Sources & add-ons")}>
            Open Sources
          </Button>
        )}
        {problem.kind === "empty" && onMonitor && <Button onClick={onMonitor}>Monitor</Button>}
      </ActionGroup>
    </Banner>
  );
}

/** Things to know about a list that has results: an account to connect, a source that failed. */
export function SourceWarnings({ download }: { download: SourceDownload }) {
  const { search, rows } = download;
  if (search.loading || !rows.length) return null;
  const failure = search.report ? failureLine(search.report) : "";
  return (
    <>
      {!download.connected && (
        <Banner title="Debrid account not connected" tone="warning">
          <p>
            MoviBox found these releases, but it downloads them through your debrid account. Connect
            it to download.
          </p>
          <ActionGroup align="start">
            <Button onClick={() => navigate("settings", "Providers")}>Connect account</Button>
          </ActionGroup>
        </Banner>
      )}
      {failure && (
        <Banner title="Some results may be missing" tone="warning">
          <p>{failure} Results from your other sources are shown.</p>
          {native && (
            <ActionGroup align="start">
              <Button onClick={search.retry}>Search again</Button>
            </ActionGroup>
          )}
        </Banner>
      )}
    </>
  );
}

/** What each add-on and indexer did in a search, and which results were set aside. */
export function SearchNotes({
  report,
  logs: withLog = true,
}: {
  report: SourceSearchReport;
  /** Offer the search's log. Off for several searches shown as one. */
  logs?: boolean;
}) {
  const [logs, setLogs] = useState(false);
  const notes = originNotes(report);
  if (!notes.length && !report.warnings.length) return null;
  const few = report.sources.length < 5 || notes.some((note) => note.tone === "failed");
  return (
    <details className="source-notes">
      <summary>{few ? "Why so few results?" : "Where these results came from"}</summary>
      <div className="source-notes-body">
        {notes.map((note) => (
          <div key={note.key} className="source-note">
            <strong>
              <i
                className={`dot ${note.tone === "ok" ? "" : note.tone === "failed" ? "error" : "idle"}`}
              />
              {note.name}
              {note.kind && <span>{note.kind}</span>}
            </strong>
            <small>{note.line}</small>
            {note.setAside.map((line) => (
              <small key={line}>{line}</small>
            ))}
          </div>
        ))}
        {report.warnings.map((warning, index) => (
          <small className="warning" key={index}>
            {warning}
          </small>
        ))}
        {native && withLog && (
          <ActionGroup align="start">
            <Button variant="ghost" onClick={() => setLogs(true)}>
              View the search log
            </Button>
          </ActionGroup>
        )}
      </div>
      <Presence>
        {logs && (
          <LogsDialog key="search-logs" subject={report.requestId} onClose={() => setLogs(false)} />
        )}
      </Presence>
    </details>
  );
}
