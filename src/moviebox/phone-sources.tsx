import { useState, type ReactNode } from "react";
import { handheld } from "./device";
import { useFreeSpace } from "./download-readings";
import { Folder } from "./icons";
import { cachedCount, filterSources, phoneSource, sourceFilters } from "./phone-labels";
import { moveFocus } from "./radio-keys";
import { SourceStatus, SourceWarnings } from "./source-list";
import { sizeLabel, type SourceView } from "./source-rows";
import { useSlice } from "./store";
import type { SourceDownload } from "./title-download";
import { FolderChoice, Tabs } from "./ui";

/** The heading of a title page's list: its name, and the figures on the right. */
export function PhoneListHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="phone-list-head">
      <h2>{title}</h2>
      <span className="phone-mono">{children}</span>
    </div>
  );
}

/** Where the download is saved, and how much room is left there. */
export function PhoneSaveRow({
  value,
  onChange,
}: {
  value: string;
  onChange: (folder: string) => void;
}) {
  const free = useFreeSpace(useSlice("preferences").folder, useSlice("library").length);
  return (
    <div className="phone-save">
      {handheld ? (
        <span className="phone-save-here">
          <Folder size={16} />
          Saved on this phone
        </span>
      ) : (
        <FolderChoice value={value} onChange={onChange} />
      )}
      {free !== undefined && <span className="phone-mono">{Math.round(free)} GB free</span>}
    </div>
  );
}

function SourceRow({
  row,
  chosen,
  onChoose,
}: {
  row: SourceView;
  chosen: boolean;
  onChoose: () => void;
}) {
  const { title, detail, warns, tag, state } = phoneSource(row);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      className={`phone-source ${chosen ? "selected" : ""}`}
      onClick={onChoose}
    >
      <i className="phone-radio" />
      <span className="phone-source-main">
        <span>
          <b>{title}</b>
          {tag && <em className={`phone-tag phone-mono ${tag.tone}`}>{tag.label}</em>}
        </span>
        <small className={warns ? "warning" : ""}>{detail}</small>
      </span>
      <span className="phone-source-side">
        <b>{sizeLabel(row.size)}</b>
        <small className={`phone-mono ${state.tone}`}>{state.label}</small>
      </span>
    </button>
  );
}

/** Every release found for a movie, with the filter over the list and the folder under it. */
export function PhoneSources({
  download,
  onMonitor,
}: {
  download: SourceDownload;
  onMonitor: () => void;
}) {
  const [picked, setPicked] = useState<string>("All");
  const { rows, release, search } = download;
  const filter = sourceFilters.find((item) => item === picked) ?? "All";
  const shown = filterSources(rows, filter);
  const cached = cachedCount(rows);
  const listed = !search.loading && rows.length > 0;
  return (
    <section className="phone-sources">
      <PhoneListHead title="Sources">
        {search.loading ? (
          "Searching…"
        ) : (
          <>
            {rows.length} {search.asking ? "so far" : "found"}
            {cached > 0 && (
              <>
                {" · "}
                <em>{cached} cached</em>
              </>
            )}
          </>
        )}
      </PhoneListHead>
      <SourceStatus download={download} onMonitor={onMonitor} />
      <SourceWarnings download={download} />
      {listed && (
        <>
          <Tabs
            segmented
            value={filter}
            onChange={setPicked}
            items={sourceFilters.map((value) => ({ value, label: value }))}
          />
          <div
            className="phone-list"
            role="radiogroup"
            aria-label="Download source"
            onKeyDown={moveFocus}
          >
            {shown.map((row) => (
              <SourceRow
                key={row.id}
                row={row}
                chosen={row.id === release?.id}
                onChoose={() => download.choose(row.id)}
              />
            ))}
            {!shown.length && (
              <p className="phone-list-empty">
                {filter === "Cached" ? "No cached sources" : `No ${filter} sources`} in this search.
              </p>
            )}
          </div>
        </>
      )}
      <PhoneSaveRow value={download.destination} onChange={download.setDestination} />
    </section>
  );
}
