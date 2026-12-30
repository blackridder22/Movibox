import { FindSubtitles, VideoSubtitles } from "./subtitles";
import { native } from "./backend";
import { handheld, worded } from "./device";
import { useState } from "react";
import {
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  Monitor,
  Play,
  Plus,
  Trash2,
  Warning,
} from "./icons";
import {
  addedLabel,
  amount,
  fileName,
  resolution,
  shortFolder,
  sourceLabel,
} from "./library-files";
import { RuleForm } from "./monitoring";
import { ruleState } from "./monitoring-rules";
import { Presence } from "./motion";
import { OlderFiles } from "./older-files";
import { navigate } from "./routing";
import { Details, InspectorArt, KeyRow, SectionHead } from "./stage";
import { demoHandoff, notify, runBackend, updateDemo, useSlice } from "./store";
import { TitleMeta } from "./title-details";
import { useTitleKeys } from "./title-download";
import { ActionGroup, Actions, Button, IconButton } from "./ui";
import { offeredTarget, targetLabel, upgradeLabel } from "./upgrades";
import type { ReactNode } from "react";
import type { DownloadHistoryEntry, LibraryEntry, Media } from "./types";

type Props = {
  entry: LibraryEntry;
  media: Media;
  download?: DownloadHistoryEntry;
  missing: boolean;
  watched: boolean;
  onWatched: () => void;
  onRemove: (trash: boolean, markWatched?: boolean) => void;
  onClose: () => void;
};

async function relink(id: string) {
  if (native) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({ directory: false, multiple: false });
    if (typeof path === "string") void runBackend("library.relink", { id, path }).catch(() => {});
    return;
  }
  updateDemo((current) => ({
    ...current,
    scenario: "normal",
    library: current.library.map((file) => (file.id === id ? { ...file, missing: false } : file)),
  }));
  notify("Demo file relinked. No filesystem scan was performed.");
}

/** Offers to watch for the preferred quality, or shows the upgrade rule that already does. */
function UpgradeWatch({ entry, media, watched }: Pick<Props, "entry" | "media" | "watched">) {
  const rules = useSlice("rules");
  const library = useSlice("library");
  const { quality } = useSlice("preferences");
  const [form, setForm] = useState(false);
  const files = library.filter((file) => file.mediaId === entry.mediaId);
  // A watched title is never downloaded by a rule, so there is nothing to offer.
  const target = watched ? undefined : offeredTarget(files, media.kind, quality);
  const rule = rules.find(
    (item) =>
      item.upgrade && item.mediaId === entry.mediaId && (item.status !== "complete" || !target),
  );
  const state = rule && ruleState(rule, !!rule.running);
  return (
    <>
      {(rule || target) && <SectionHead>Monitor</SectionHead>}
      {rule && state ? (
        <KeyRow
          icon={<Monitor size={15} />}
          trailing={
            <>
              {state.label}
              <ChevronRight size={13} />
            </>
          }
          label={`${upgradeLabel(rule)}: ${state.label}. Open the monitor`}
          onClick={() => navigate("monitoring", rule.id)}
        >
          {upgradeLabel(rule)}
        </KeyRow>
      ) : (
        target && (
          <KeyRow
            icon={<Monitor size={15} />}
            trailing={<Plus size={13} />}
            label={`Watch for a ${targetLabel(target)} upgrade`}
            onClick={() => setForm(true)}
          >
            Watch for a {targetLabel(target)} upgrade
          </KeyRow>
        )
      )}
      <Presence>
        {form && (
          <RuleForm
            key="RuleForm"
            mediaId={entry.mediaId}
            upgradeTo={target}
            onClose={() => setForm(false)}
          />
        )}
      </Presence>
    </>
  );
}

/** The right-hand pane for a movie file: where it is, what it is, and what can be done with it. */
export function LibraryInspector({
  entry,
  media,
  download,
  missing,
  watched,
  onWatched,
  onRemove,
  onClose,
}: Props) {
  const preferences = useSlice("preferences");
  const name = native ? fileName(entry.path) : `${media.title} (${media.year}).mkv`;
  const folder = native ? entry.path.slice(0, -name.length - 1) : entry.path;
  const play = () => {
    if (missing)
      notify(
        worded(
          "File not found. Locate the file or reconnect its drive.",
          "File not found. It is no longer on this phone.",
        ),
      );
    else if (native) void runBackend("library.open", { id: entry.id }).catch(() => {});
    else demoHandoff("Open in default player");
  };
  const reveal = () => {
    if (native) void runBackend("library.reveal", { id: entry.id }).catch(() => {});
    else demoHandoff("Reveal in folder");
  };
  const remove = () => onRemove(false);
  useTitleKeys({ Enter: play, ...(!handheld && { R: reveal }), Delete: remove, Backspace: remove });
  const status = missing
    ? "File missing"
    : watched
      ? "Watched"
      : native
        ? "Ready to watch"
        : "Demo entry · file not verified";
  const size = entry.size > 0 ? amount(entry.size) : "Size unknown";
  const rows: [string, ReactNode][] = [
    ["Status", status],
    [
      "Location",
      <span key="folder" title={entry.path}>
        {shortFolder(folder, preferences.folder)}
      </span>,
    ],
    ["Quality", entry.quality || "Not recorded"],
    ["Size", size],
  ];
  if (entry.episodes.length)
    rows.push(["Episodes", `Season ${entry.season} · ${entry.episodes.join(", ")}`]);
  if (download) rows.push(["Source", sourceLabel(download)]);
  return (
    <>
      <div className="inspector-scroll">
        <InspectorArt
          media={media}
          expandLabel="Open in Discover"
          onExpand={() => navigate("discover", media.id, { view: "page" })}
          closeLabel="Close file details"
          onClose={onClose}
        />
        <div key={entry.id} className="drawer-content inspector-body swap">
          <TitleMeta media={media} />
          {missing && (
            <div className="info-card error">
              <b>
                <Warning size={15} />
                File not found
              </b>
              <span>
                {worded(
                  "Reconnect the drive or locate the file. Your library entry is safe.",
                  "The video is no longer on this phone. Download it again, or remove it from your Library.",
                )}
              </span>
              {!handheld && (
                <ActionGroup align="start">
                  <Button onClick={() => void relink(entry.id)}>
                    <Folder size={15} />
                    Locate file…
                  </Button>
                </ActionGroup>
              )}
            </div>
          )}
          <SectionHead note={download && addedLabel(download.finishedAt)}>File</SectionHead>
          <div className="info-card">
            <div className="source-card-top">
              <strong>{resolution(entry) || "Quality not recorded"}</strong>
              <span className="tag">{size}</span>
            </div>
            <div className="source-card-sub mono" title={name}>
              {name}
            </div>
          </div>
          <Details rows={rows} />
          {!missing && <UpgradeWatch entry={entry} media={media} watched={watched} />}
          <OlderFiles entries={[entry]} />
          <SectionHead>Actions</SectionHead>
          <ActionGroup align="start">
            <Button onClick={onWatched}>
              <Check size={15} />
              {watched ? "Mark unwatched" : "Mark watched"}
            </Button>
            {!missing && (
              <FindSubtitles
                target="library"
                id={entry.id}
                video={media.title}
                series={!!entry.episodes.length}
              />
            )}
            <Actions
              label="Manage library entry"
              items={[
                {
                  label: worded("Mark watched and move to Trash…", "Mark watched and delete file…"),
                  run: () => onRemove(true, true),
                  danger: true,
                },
                {
                  label: worded("Move file to Trash…", "Delete file from this phone…"),
                  run: () => onRemove(true),
                  danger: true,
                },
                { label: "Remove from Library…", run: remove, danger: true },
              ]}
            >
              Manage library entry
            </Actions>
          </ActionGroup>
          <VideoSubtitles id={entry.id} />
        </div>
      </div>
      <div className="inspector-hint">
        {!handheld && (
          <>
            <kbd>R</kbd>
            Reveal file
          </>
        )}
        <kbd>Del</kbd>
        Remove
      </div>
      <div className="inspector-foot">
        <Button
          variant="primary"
          className="button-lg"
          title={worded(
            "Open this video in your default media player",
            "Open this video in a player app",
          )}
          onClick={play}
        >
          <Play size={16} />
          Play
          <kbd className="key-ink">Enter</kbd>
        </Button>
        {!handheld && (
          <IconButton label="Reveal file" onClick={reveal}>
            <FolderOpen size={17} />
          </IconButton>
        )}
        <IconButton label="Remove from Library…" className="library-remove" onClick={remove}>
          <Trash2 size={17} />
        </IconButton>
      </div>
    </>
  );
}
