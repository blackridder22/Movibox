import { useState } from "react";
import { native } from "./backend";
import { Trash2 } from "./icons";
import { amount, countLabel, fileName, resolution } from "./library-files";
import { Presence } from "./motion";
import { SectionHead } from "./stage";
import { notify, runBackend, updateDemo } from "./store";
import { ActionGroup, Button, Confirm } from "./ui";
import type { LibraryEntry } from "./types";

type OlderFile = NonNullable<LibraryEntry["olderFiles"]>[number];

async function moveToTrash(entry: LibraryEntry, file: OlderFile) {
  if (!native) {
    updateDemo((state) => ({
      ...state,
      library: state.library.map((item) =>
        item.id === entry.id
          ? { ...item, olderFiles: item.olderFiles?.filter((older) => older.id !== file.id) }
          : item,
      ),
    }));
    notify("Older file removed from the demo. No real file was moved.");
    return;
  }
  try {
    const { trashed } = (await runBackend("library.trashOlder", {
      id: entry.id,
      olderId: file.id,
    })) as { trashed: boolean };
    notify(trashed ? "Older file moved to the Trash." : "The older file was already gone.");
  } catch {
    // runBackend has already told the user why the file was kept.
  }
}

/** The files a quality upgrade left on disk, each with a way to clean it up. */
export function OlderFiles({ entries }: { entries: LibraryEntry[] }) {
  const [asked, setAsked] = useState<{ entry: LibraryEntry; file: OlderFile } | null>(null);
  const older = entries.flatMap((entry) =>
    (entry.olderFiles ?? []).map((file) => ({ entry, file })),
  );
  return (
    <>
      {older.length > 0 && (
        <SectionHead note={older.length > 1 ? countLabel(older.length, "file") : undefined}>
          Older copy
        </SectionHead>
      )}
      {older.map(({ entry, file }) => (
        <div key={file.id} className="info-card">
          <div className="source-card-top">
            <strong>{resolution(file) || "Quality not recorded"}</strong>
            {file.size > 0 && <span className="tag">{amount(file.size)}</span>}
          </div>
          <div className="source-card-sub mono" title={file.path}>
            {fileName(file.path)}
          </div>
          <small>
            {`Replaced by the ${resolution(entry) || "newer"} file and kept on disk, so both exist.`}
          </small>
          <ActionGroup align="start">
            <Button disabled={entry.missing} onClick={() => setAsked({ entry, file })}>
              <Trash2 size={15} />
              Move the older file to the Trash
            </Button>
          </ActionGroup>
        </div>
      ))}
      <Presence>
        {asked && (
          <Confirm
            key="Confirm"
            title="Move the older file to the Trash?"
            description={`${fileName(asked.file.path)} moves to the system Trash. The ${resolution(asked.entry) || "newer"} file stays in your Library.`}
            confirm="Move to Trash"
            onClose={() => setAsked(null)}
            onConfirm={() => {
              setAsked(null);
              void moveToTrash(asked.entry, asked.file);
            }}
          />
        )}
      </Presence>
    </>
  );
}
