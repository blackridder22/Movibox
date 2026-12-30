import { useMemo, useState } from "react";
import { native } from "./backend";
import { handheld, worded } from "./device";
import {
  ArrowDownToLine,
  Captions,
  ChevronDown,
  ChevronRight,
  Clock3,
  Folder,
  Languages,
  Monitor,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Warning,
} from "./icons";
import { changeJob, mediaById, saveRule } from "./model";
import { NextUp } from "./monitoring-calendar";
import {
  checkLabel,
  lastChecked,
  nextCheckLabel,
  parseCheck,
  resultCode,
  ruleDownloads,
  ruleGroup,
  ruleLine,
  ruleState,
  ruleSummary,
  whyOf,
  type RuleDownload,
} from "./monitoring-rules";
import { ruleScope, scopeName } from "./monitoring-scope";
import { OlderFiles } from "./older-files";
import { lowerQuality } from "./release-options";
import { navigate } from "./routing";
import { createScheduleDraft, saveRuleSchedule, scheduleError, scheduleSentence } from "./schedule";
import { Details, InspectorArt, KeyRow, Option, Options, SectionHead } from "./stage";
import { notify, runBackend, updateDemo, useSlice } from "./store";
import { viewSubtitleTasks } from "./subtitle-activity";
import { selectSubtitleTasks } from "./subtitle-tasks";
import { useTitleKeys } from "./title-download";
import { Button, IconButton, Toggle } from "./ui";
import type { Rule } from "./types";
import { retarget } from "./upgrades";

const shownChecks = 4;
const shownDownloads = 5;

function subtitleSetting(rule: Rule) {
  if (rule.subtitleMode === "off") return "Off";
  const languages =
    rule.subtitleMode === "custom"
      ? rule.subtitleLanguages?.join(", ") || "No language chosen"
      : "Use global settings";
  return rule.subtitleExisting ? `${languages} · existing files too` : languages;
}

function ruleDetails(rule: Rule): [string, string][] {
  const rows: [string, string][] = [
    ["Name", rule.name],
    ["Next check", nextCheckLabel(rule, native)],
    ["Time zone", rule.timezone],
    ["Window", rule.window],
  ];
  if (rule.upgrade && mediaById(rule.mediaId).kind === "series")
    rows.push(["Season", rule.season === 0 ? "All seasons" : `Season ${rule.season}`]);
  if (rule.episodes?.length) rows.push(["Episodes", rule.episodes.join(", ")]);
  rows.push(["Subtitles", subtitleSetting(rule)]);
  return rows;
}

/** Where the user fixes what a monitor is waiting for. */
const fixes: Record<string, { label: string; section: string }> = {
  needs_provider: { label: "Connect your account", section: "Providers" },
  needs_source: { label: "Add a source", section: "Sources & add-ons" },
};

function RuleResult({ rule, checking }: { rule: Rule; checking: boolean }) {
  const { text, fact } = ruleLine(rule, checking);
  const state = ruleState(rule, checking);
  const fix = checking ? undefined : fixes[resultCode(rule)];
  if (ruleGroup(rule) === "needs" && !checking)
    return (
      <div className="info-card error" role="status">
        <b>
          <Warning size={15} />
          {state.label}
        </b>
        <span>{text}</span>
        {fact && <small>{fact}</small>}
        {fix && (
          <Button onClick={() => navigate("settings", fix.section)}>
            {fix.label}
            <ChevronRight size={13} />
          </Button>
        )}
      </div>
    );
  return (
    <div className="info-card" role="status">
      <span className={`tag ${state.tag}`}>
        {state.dot !== undefined && <i className={`dot ${state.dot}`} />}
        {state.label}
      </span>
      <span className="rule-result">{text}</span>
      {fact && <small>{fact}</small>}
    </div>
  );
}

function RuleWhy({ rule }: { rule: Rule }) {
  const why = whyOf(rule);
  if (!why) return null;
  return (
    <>
      <SectionHead>{why.title}</SectionHead>
      {why.reason && <p className="rule-why">{why.reason}</p>}
      {why.rows.length > 0 && <Details rows={why.rows} />}
    </>
  );
}

function retry(download: RuleDownload) {
  if (native) void runBackend("job.retry", { id: download.id }).catch(() => {});
  else {
    updateDemo((state) => changeJob(state, download.id, "queued"));
    notify("Preview only: the download is back in the queue. Nothing is transferred.");
  }
}

// Downloads change several times a second; reading them here keeps that out of the inspector.
function RuleDownloads({ rule }: { rule: Rule }) {
  const jobs = useSlice("jobs");
  const history = useSlice("history");
  const library = useSlice("library");
  const [all, setAll] = useState(false);
  const downloads = useMemo(
    () => ruleDownloads(rule.id, { jobs, history, library }),
    [rule.id, jobs, history, library],
  );
  if (!downloads.length) return null;
  const more = downloads.length > shownDownloads;
  return (
    <>
      <SectionHead
        note={
          more ? (
            <button onClick={() => setAll((value) => !value)}>
              {all ? "Show fewer" : `Show all ${downloads.length}`}
            </button>
          ) : (
            downloads.length
          )
        }
      >
        Downloads from this monitor
      </SectionHead>
      <div className="rule-downloads">
        {(all ? downloads : downloads.slice(0, shownDownloads)).map((download) => (
          <div key={download.id} className="rule-download">
            <KeyRow
              icon={<i className={`dot ${download.dot}`} />}
              trailing={
                <>
                  {download.state}
                  <ChevronRight size={13} />
                </>
              }
              label={`${download.tag}: ${download.state}. Open it`}
              onClick={() => navigate(download.page, download.detail)}
            >
              <span className="mono">{download.tag}</span>
            </KeyRow>
            {(download.error || download.retry) && (
              <div className="info-card error">
                <span>{download.error || "This download failed."}</span>
                {download.retry && (
                  <Button onClick={() => retry(download)}>
                    <RefreshCw size={14} />
                    Try again
                  </Button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/** The right-hand pane for a monitor: what its last check found and why, its downloads, its settings. */
export function RuleInspector({
  rule,
  checking,
  blocked,
  onRun,
  onToggle,
  onEdit,
  onHistory,
  onDelete,
  onClose,
}: {
  rule: Rule;
  checking: boolean;
  /** Another monitor is being checked, so this one has to wait. */
  blocked: boolean;
  /** Checks now. A paused monitor is resumed first, which the button says. */
  onRun: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onHistory: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const subtitleTasks = useSlice("subtitleTasks") ?? [];
  const library = useSlice("library");
  const media = mediaById(rule.mediaId);
  const series = media.kind === "series";
  const tasks = selectSubtitleTasks(subtitleTasks, "rule", rule.id).length;
  const checks = rule.history.slice(0, shownChecks);
  // Offered only while the monitor is on and its last check found nothing good enough.
  const lower =
    !rule.upgrade && rule.status === "active" && resultCode(rule) === "searching"
      ? lowerQuality(rule.quality)
      : undefined;
  const cadence = rule.scheduleMode === "manual" ? "only when you ask" : scheduleSentence(rule);
  const save = (patch: Partial<Rule>, then?: () => void) => {
    const next = { ...rule, ...patch };
    const saved = () => {
      notify("Monitor updated.");
      then?.();
    };
    if (native) void runBackend("rule.save", next).then(saved, () => {});
    else {
      updateDemo((s) => saveRule(s, next));
      saved();
    }
  };
  const setAutomatic = (enabled: boolean) => {
    const next: Rule = { ...rule, scheduleMode: enabled ? "scheduled" : "manual" };
    const draft = createScheduleDraft(next);
    if (enabled && scheduleError(draft)) onEdit();
    else save(saveRuleSchedule(next, draft));
  };
  const chooseRelease = () =>
    navigate(
      "discover",
      rule.mediaId,
      series && ruleScope(rule).season ? { season: ruleScope(rule).season } : undefined,
    );
  useTitleKeys({ Enter: onRun, E: onEdit, H: onHistory });
  return (
    <>
      <div className="inspector-scroll">
        <InspectorArt
          media={media}
          onExpand={onHistory}
          expandLabel="Open check history"
          onClose={onClose}
          closeLabel="Close monitor details"
        />
        <div key={rule.id} className="drawer-content inspector-body rule-inspector swap">
          <SectionHead note={lastChecked(rule)}>Last check</SectionHead>
          <RuleResult rule={rule} checking={checking} />
          <RuleWhy rule={rule} />
          {!rule.upgrade && (
            <div className="rule-settings">
              {lower && (
                <KeyRow
                  icon={<ArrowDownToLine size={15} />}
                  trailing={<ChevronRight size={13} />}
                  label={`Accept lower quality: change this monitor to ${lower} and check again`}
                  onClick={() => save(retarget(rule, media.title, { quality: lower }), onRun)}
                >
                  Accept lower quality: {lower}
                </KeyRow>
              )}
              <KeyRow
                icon={<Search size={15} />}
                trailing={<ChevronRight size={13} />}
                label={`Choose a release yourself: open ${media.title} in Discover`}
                onClick={chooseRelease}
              >
                Choose a release yourself
              </KeyRow>
            </div>
          )}
          <RuleDownloads rule={rule} />
          {rule.upgrade && (
            <OlderFiles entries={library.filter((file) => file.mediaId === rule.mediaId)} />
          )}
          {series && !rule.upgrade && <NextUp rule={rule} />}
          <SectionHead>What it does</SectionHead>
          <div className="rule-settings">
            {series && !rule.upgrade && (
              <KeyRow
                icon={<Monitor size={15} />}
                trailing={<ChevronDown size={13} />}
                label={`Downloads: ${scopeName(rule, media.kind)}. Edit monitor`}
                onClick={onEdit}
              >
                Downloads: {scopeName(rule, media.kind)}
              </KeyRow>
            )}
            <KeyRow
              icon={<Sparkles size={15} />}
              trailing={<ChevronDown size={13} />}
              label={`${rule.upgrade ? ruleSummary(rule) : `Quality: ${rule.quality}`}. Edit monitor`}
              onClick={onEdit}
            >
              {rule.upgrade ? ruleSummary(rule) : `Quality: ${rule.quality}`}
            </KeyRow>
            <KeyRow
              icon={<Languages size={15} />}
              trailing={<ChevronDown size={13} />}
              label={`Audio language: ${rule.language}. Edit monitor`}
              onClick={onEdit}
            >
              Audio: {rule.language}
            </KeyRow>
            <KeyRow
              icon={<Clock3 size={15} />}
              trailing={<ChevronDown size={13} />}
              label={`Checks: ${cadence}. Edit monitor`}
              onClick={onEdit}
            >
              Checks: {cadence}
            </KeyRow>
            {!handheld && (
              <KeyRow
                icon={<Folder size={15} />}
                trailing={<ChevronDown size={13} />}
                label={`Save to: ${rule.destination}. Edit monitor`}
                onClick={onEdit}
              >
                <span title={rule.destination}>{rule.destination}</span>
              </KeyRow>
            )}
          </div>
          <Options>
            <Option label="Monitor on">
              <Toggle label="Monitor on" checked={rule.status !== "paused"} onChange={onToggle} />
            </Option>
            <Option label="Check automatically">
              <Toggle
                label="Check automatically"
                checked={rule.scheduleMode !== "manual"}
                disabled={checking}
                onChange={setAutomatic}
              />
            </Option>
            {rule.upgrade && (
              <Option
                label={worded(
                  "Move the replaced file to the Trash",
                  "Delete the replaced file from this phone",
                )}
              >
                <Toggle
                  label={worded(
                    "Move the replaced file to the Trash",
                    "Delete the replaced file from this phone",
                  )}
                  checked={!!rule.trashReplaced}
                  disabled={checking}
                  onChange={(trashReplaced) => save({ trashReplaced })}
                />
              </Option>
            )}
          </Options>
          <SectionHead>Details</SectionHead>
          <Details rows={ruleDetails(rule)} />
          <KeyRow
            icon={<Captions size={15} />}
            trailing={
              <>
                {tasks > 0 && <span className="mono">{tasks}</span>}
                <ChevronRight size={13} />
              </>
            }
            label="View this monitor's subtitle tasks"
            onClick={() => viewSubtitleTasks("rule", rule.id)}
          >
            View subtitle tasks
          </KeyRow>
          <SectionHead note={<button onClick={onHistory}>View full history</button>}>
            Activity
          </SectionHead>
          {checks.length ? (
            <dl className="credits rule-activity">
              {checks.map((line, index) => {
                const { when, short, text } = parseCheck(line);
                return (
                  <div key={rule.history.length - index}>
                    <dt title={when}>{short}</dt>
                    <dd title={text}>{text}</dd>
                  </div>
                );
              })}
            </dl>
          ) : (
            <small>No checks recorded yet.</small>
          )}
        </div>
      </div>
      <div className="inspector-hint">
        <kbd>E</kbd>
        Edit monitor
        <kbd>H</kbd>
        Check history
      </div>
      <div className="inspector-foot">
        <Button
          variant="primary"
          className="button-lg"
          busy={checking}
          disabled={blocked}
          onClick={onRun}
        >
          {!checking && <RefreshCw size={16} />}
          {checking ? "Checking" : checkLabel(rule)}
          {!checking && <kbd className="key-ink">Enter</kbd>}
        </Button>
        <IconButton label="Edit monitor" onClick={onEdit}>
          <Pencil size={17} />
        </IconButton>
        <IconButton label="Delete monitor" className="rule-delete" onClick={onDelete}>
          <Trash2 size={17} />
        </IconButton>
      </div>
    </>
  );
}
