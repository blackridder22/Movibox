import type { CSSProperties } from "react";
import { native } from "./backend";
import { useDiskSpace } from "./download-readings";
import { amount, countLabel, totalSize } from "./library-files";
import { useSlice } from "./store";
import type { LibraryEntry } from "./types";

// The preview's Storage settings describe the same made-up volume.
const previewFree = 357.4;

/** What the library takes up on disk. Files that are missing take up nothing. */
export function StorageStrip({
  movies,
  series,
  titles,
}: {
  movies: LibraryEntry[];
  series: LibraryEntry[];
  titles: number;
}) {
  const disk = useDiskSpace(useSlice("preferences").folder, movies.length + series.length);
  const free = native ? disk && disk.free / 1e9 : previewFree;
  const onDisk = (entries: LibraryEntry[]) => totalSize(entries.filter((file) => !file.missing));
  const parts = [
    { label: "Movies", tone: "movies", size: onDisk(movies) },
    { label: "Series", tone: "series", size: onDisk(series) },
    ...(free === undefined ? [] : [{ label: "Free", tone: "free", size: free }]),
  ].filter((part) => part.size > 0);
  return (
    <section
      className="library-storage enter"
      aria-label="Library storage"
      style={{ "--i": 1 } as CSSProperties}
    >
      <div className="library-storage-bar" aria-hidden="true">
        {parts.map((part) => (
          <i key={part.tone} className={part.tone} style={{ flexGrow: part.size }} />
        ))}
      </div>
      <div className="library-storage-legend">
        {parts.map((part) => (
          <span key={part.tone}>
            <i className={part.tone} />
            {part.label}
            <b>{amount(part.size)}</b>
          </span>
        ))}
        <span className="library-storage-note">
          {countLabel(titles, "title")} · {amount(onDisk(movies) + onDisk(series))}
        </span>
      </div>
    </section>
  );
}
