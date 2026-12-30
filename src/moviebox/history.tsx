import { Fragment, useState } from "react";
import { native } from "./backend";
import { handheld } from "./device";
import {
  durationLabel,
  finishedLabel,
  groupByDay,
  inRange,
  ranges,
  speeds,
  statusLabel,
  timeLabel,
  type Range,
} from "./history-entries";
import { HistoryInspector } from "./history-inspector";
import { Check, Trash2, Warning, X } from "./icons";
import { Presence } from "./motion";
import { usePhone } from "./phone";
import { PhoneSelectBar } from "./phone-select";
import { leaveTo, navigate } from "./routing";
import { GroupLabel, ListRow, RowActions, RowMain, Spark, StageBar, Stat, Stats } from "./stage";
import { demoHandoff, notify, runBackend, updateDemo, useSlice } from "./store";
import {
  Actions,
  Button,
  CheckBox,
  Choice,
  Confirm,
  Drawer,
  Empty,
  Tabs,
  type MenuAction,
} from "./ui";
import type { DownloadHistoryEntry } from "./types";
import "./history.css";

const outcomes = {
  completed: { word: "Finished", icon: <Check size={13} /> },
  failed: { word: "Failed", icon: <Warning size={13} /> },
  canceled: { word: "Canceled", icon: <X size={13} /> },
} as const;

const filters: {
  value: string;
  label: string;
  matches: (entry: DownloadHistoryEntry) => boolean;
}[] = [
  { value: "all", label: "All", matches: () => true },
  { value: "completed", label: "Completed", matches: (entry) => entry.status === "completed" },
  { value: "monitoring", label: "Monitors", matches: (entry) => entry.trigger === "monitoring" },
  { value: "failed", label: "Failed", matches: (entry) => entry.status === "failed" },
  { value: "canceled", label: "Canceled", matches: (entry) => entry.status === "canceled" },
];

const sparkReadings = 3;

function HistoryStats({
  entries,
  all,
}: {
  entries: DownloadHistoryEntry[];
  all: DownloadHistoryEntry[];
}) {
  const week = all.filter((entry) => entry.status === "completed" && inRange(entry, "Last 7 days"));
  const size = week.reduce((sum, entry) => sum + entry.size, 0);
  const speed = speeds(entries);
  const failed = entries.filter((entry) => entry.status === "failed");
  return (
    <Stats>
      <Stat
        label="Downloaded this week"
        value={`${Number(size.toFixed(1))} GB`}
        unit={`· ${week.length} ${week.length === 1 ? "download" : "downloads"}`}
      />
      {speed.average > 0 && (
        <Stat label="Average speed, waits included" value={speed.average.toFixed(1)} unit="MB/s">
          {speed.each.length >= sparkReadings && <Spark values={speed.each.slice(-12)} />}
        </Stat>
      )}
      <Stat
        label="Failed"
        value={failed.length}
        unit={`of ${entries.length} ${entries.length === 1 ? "attempt" : "attempts"}`}
      >
        {failed[0] && (
          <span className="tag tag-error" title={failed[0].label}>
            <i className="dot error" />
            <span>{failed[0].label}</span>
          </span>
        )}
      </Stat>
    </Stats>
  );
}

function EventLine({ entry }: { entry: DownloadHistoryEntry }) {
  const duration = entry.status === "completed" ? durationLabel(entry) : "";
  const about =
    (entry.status === "failed" && entry.error) || entry.quality || "Source details unavailable";
  return (
    <>
      <span className="event-outcome">{outcomes[entry.status].word}</span> <b>{entry.label}</b>
      {` · ${about}`}
      {duration && ` in ${duration}`}
      {entry.attempt > 1 && ` · Attempt ${entry.attempt}`}
      {entry.trigger === "monitoring" && " · added by a monitor"}
    </>
  );
}

function EventRow({
  entry,
  open,
  checked,
  onCheck,
  actions,
  picking = false,
}: {
  entry: DownloadHistoryEntry;
  open: boolean;
  checked: boolean;
  /** Records are being picked on the phone: a tap anywhere on the row picks it. */
  picking?: boolean;
  onCheck: (checked: boolean) => void;
  actions: MenuAction[];
}) {
  return (
    <ListRow className="event-row" selected={open || (picking && checked)}>
      <time className="event-time" dateTime={new Date(entry.finishedAt).toISOString()}>
        {timeLabel(entry.finishedAt)}
      </time>
      <span className={`event-icon ${entry.status}`}>
        {outcomes[entry.status].icon}
        <span className="list-row-select">
          <CheckBox label={`Select ${entry.label}`} checked={checked} onChange={onCheck} />
        </span>
      </span>
      <RowMain
        title={<EventLine entry={entry} />}
        label={`${picking ? (checked ? "Leave out" : "Pick") : "View details for"} ${entry.label}, ${statusLabel[entry.status].toLowerCase()} ${finishedLabel(entry.finishedAt)}`}
        onOpen={() => (picking ? onCheck(!checked) : navigate("history", entry.id))}
      />
      {!!entry.size && <span className="event-size">{entry.size} GB</span>}
      <RowActions>
        <Actions label={`Actions for ${entry.label}`} items={actions} />
      </RowActions>
    </ListRow>
  );
}

export function HistoryPage({ detail }: { detail?: string }) {
  const allHistory = useSlice("history");
  const rules = useSlice("rules");
  const [chosenTab, setTab] = useState("all");
  const [range, setRange] = useState<Range>("All time");
  const [selected, setSelected] = useState<string[]>([]);
  const phone = usePhone();
  const [pickMode, setPicking] = useState(false);
  const [removeIds, setRemoveIds] = useState<string[] | null>(null);
  const [clear, setClear] = useState(false);
  const recent = allHistory
    .filter((entry) => inRange(entry, range))
    .sort((a, b) => b.finishedAt - a.finishedAt);
  const tabs = filters.filter(({ value, matches }) => value === "all" || allHistory.some(matches));
  const filter = tabs.find(({ value }) => value === chosenTab) ?? filters[0]!;
  const history = recent.filter(filter.matches);
  const entry = allHistory.find((item) => item.id === detail);
  const selectedVisible = selected.filter((id) => history.some((item) => item.id === id));
  // The phone picks records in a mode of its own; on desktop a row's checkbox shows on hover.
  const picking = phone && pickMode && history.length > 0;
  const stopPicking = () => {
    setPicking(false);
    setSelected([]);
  };

  const remove = async (ids: string[]) => {
    if (native) await runBackend("history.remove", { ids });
    else {
      updateDemo((current) => ({
        ...current,
        history: current.history.filter((item) => !ids.includes(item.id)),
      }));
      notify("History records removed. Downloaded files were kept.");
    }
    stopPicking();
    setRemoveIds(null);
    if (detail && ids.includes(detail)) navigate("history");
  };

  const fileAction = (item: DownloadHistoryEntry, action: "open" | "reveal") => {
    if (native) void runBackend(`history.${action}`, { id: item.id }).catch(() => {});
    else demoHandoff(action === "open" ? "Open downloaded file" : "Reveal downloaded file");
  };

  const actionsFor = (item: DownloadHistoryEntry): MenuAction[] => [
    { label: "View details", run: () => navigate("history", item.id) },
    { label: "Open file", disabled: !item.fileExists, run: () => fileAction(item, "open") },
    ...(!handheld
      ? [
          {
            label: "Reveal in folder",
            disabled: !item.fileExists,
            run: () => fileAction(item, "reveal"),
          },
        ]
      : []),
    { label: "Remove record", danger: true, run: () => setRemoveIds([item.id]) },
  ];

  return (
    <>
      <section className="page history-page">
        <StageBar title="History">
          <Tabs
            segmented
            value={filter.value}
            onChange={(value) => {
              setTab(value);
              stopPicking();
            }}
            items={tabs.map(({ value, label, matches }) => ({
              value,
              label,
              count: value === "failed" ? recent.filter(matches).length : undefined,
            }))}
          />
          <span className="spacer" />
          {picking || (selectedVisible.length && !phone) ? (
            <>
              <CheckBox
                label="Select all visible history records"
                checked={selectedVisible.length === history.length}
                indeterminate={
                  selectedVisible.length > 0 && selectedVisible.length !== history.length
                }
                onChange={(checked) => setSelected(checked ? history.map((item) => item.id) : [])}
              />
              <strong>{selectedVisible.length} selected</strong>
              {!phone && (
                <>
                  <Button onClick={() => setRemoveIds(selectedVisible)}>Remove selected</Button>
                  <Button variant="ghost" onClick={() => setSelected([])}>
                    Clear selection
                  </Button>
                </>
              )}
            </>
          ) : (
            !!allHistory.length && (
              <>
                <Choice
                  className="sort-choice"
                  label="Time range"
                  value={range}
                  options={[...ranges]}
                  onChange={(value) => {
                    setRange(value as Range);
                    setSelected([]);
                  }}
                />
                <Actions
                  label="History actions"
                  items={[
                    ...(phone
                      ? [
                          {
                            label: "Select records",
                            disabled: !history.length,
                            run: () => setPicking(true),
                          },
                        ]
                      : []),
                    {
                      label: "Select all visible",
                      disabled: !history.length,
                      run: () => {
                        setSelected(history.map((item) => item.id));
                        setPicking(true);
                      },
                    },
                    { label: "Clear history", danger: true, run: () => setClear(true) },
                  ]}
                />
              </>
            )
          )}
        </StageBar>
        {!!allHistory.length && <HistoryStats entries={recent} all={allHistory} />}
        {!history.length ? (
          <Empty
            title={allHistory.length ? "No matching history" : "No download history yet"}
            description={
              !allHistory.length
                ? "Completed, failed, and canceled attempts will appear here automatically."
                : range === "All time"
                  ? "Choose another result filter."
                  : "Choose another result filter or a longer time range."
            }
          />
        ) : (
          groupByDay(history).map((group) => (
            <Fragment key={group.day}>
              <GroupLabel>{group.day}</GroupLabel>
              <div
                className={`row-list ${selectedVisible.length || picking ? "selecting" : ""} ${picking ? "picking" : ""}`}
              >
                {group.entries.map((item) => (
                  <EventRow
                    key={item.id}
                    entry={item}
                    open={item.id === detail}
                    checked={selected.includes(item.id)}
                    picking={picking}
                    onCheck={(checked) =>
                      setSelected((current) =>
                        checked
                          ? [...new Set([...current, item.id])]
                          : current.filter((id) => id !== item.id),
                      )
                    }
                    actions={actionsFor(item)}
                  />
                ))}
              </div>
            </Fragment>
          ))
        )}
      </section>
      {picking && (
        <PhoneSelectBar onDone={stopPicking}>
          <button
            type="button"
            className="phone-cap phone-bar-main"
            disabled={!selectedVisible.length}
            onClick={() => setRemoveIds(selectedVisible)}
          >
            <Trash2 size={16} />
            Remove {selectedVisible.length || ""}
          </button>
        </PhoneSelectBar>
      )}
      <Presence>
        {entry && (
          <Drawer key="HistoryDrawer" bare title={entry.label} onClose={() => leaveTo("history")}>
            <HistoryInspector
              entry={entry}
              hasRule={!!entry.ruleId && rules.some((rule) => rule.id === entry.ruleId)}
              onFile={(action) => fileAction(entry, action)}
              onRemove={() => setRemoveIds([entry.id])}
              onClose={() => leaveTo("history")}
            />
          </Drawer>
        )}
      </Presence>
      <Presence>
        {removeIds && (
          <Confirm
            key="RemoveHistory"
            title={`Remove ${removeIds.length === 1 ? "history record" : `${removeIds.length} history records`}?`}
            description="Only the activity records will be removed. Downloaded files, Library entries, and monitoring rules will stay."
            confirm="Remove records"
            onClose={() => setRemoveIds(null)}
            onConfirm={() => void remove(removeIds).catch(() => {})}
          />
        )}
      </Presence>
      <Presence>
        {clear && (
          <Confirm
            key="ClearHistory"
            title="Clear all download history?"
            description="This removes activity records only. Downloaded files, Library entries, and monitoring rules will stay."
            confirm="Clear history"
            onClose={() => setClear(false)}
            onConfirm={async () => {
              if (native) await runBackend("history.clear");
              else {
                updateDemo((current) => ({ ...current, history: [] }));
                notify("Download history cleared. Downloaded files were kept.");
              }
              setSelected([]);
              setClear(false);
              navigate("history");
            }}
          />
        )}
      </Presence>
    </>
  );
}
