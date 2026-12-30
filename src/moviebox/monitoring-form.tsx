import { useRef, useState } from "react";
import { native } from "./backend";
import { handheld, worded } from "./device";
import { mediaById, saveRule } from "./model";
import { useEpisodeData, useNow } from "./monitoring-calendar";
import {
  coverNotice,
  existingMonitors,
  idsOf,
  progressOf,
  refusedFor,
  scopeSentence,
  seenOf,
  type Seen,
} from "./monitoring-plan";
import { ruleState, ruleSummary } from "./monitoring-rules";
import { ruleScope, scopeFields, type Scope } from "./monitoring-scope";
import { Presence } from "./motion";
import { checkSoon } from "./quick-monitor";
import { audioHint, languageOptions, qualityOptions, withCurrent } from "./release-options";
import { navigate } from "./routing";
import { newRule } from "./rule-defaults";
import { createScheduleDraft, saveRuleSchedule, scheduleError, scheduleSentence } from "./schedule";
import { ScheduleEditor } from "./schedule-editor";
import { previewAddons, sourceSetup } from "./source-setup";
import { notify, runBackend, updateDemo, useSlice } from "./store";
import { viewSubtitleTasks } from "./subtitle-activity";
import { repairNote } from "./subtitle-tasks";
import { RuleSubtitles } from "./subtitles";
import {
  ActionGroup,
  Banner,
  Button,
  Choice,
  Confirm,
  Field,
  FolderChoice,
  Input,
  Modal,
  SettingRow,
  Tabs,
} from "./ui";
import type { Media, Rule } from "./types";
import { UpgradeFields } from "./upgrade-fields";
import { canUpgrade, retarget, targetsAbove, upgradeTargets } from "./upgrades";
import "./monitoring-form.css";

const scopes: { scope: Scope; label: string }[] = [
  { scope: "new", label: "New episodes as they air" },
  { scope: "all", label: "Everything I haven't watched" },
  { scope: "season", label: "One season" },
];

/** Seasons the catalog lists, or the first ten when it lists none; the chosen one is always there. */
function seasonsOf(media: Media, chosen: number) {
  const listed = media.episodes.map((item) => item.season).filter((season) => season > 0);
  const seasons = listed.length ? listed : Array.from({ length: 10 }, (_, index) => index + 1);
  return [...new Set(chosen > 0 ? [...seasons, chosen] : seasons)].sort((a, b) => a - b);
}

/** The season picked by default: the one with the newest episode that is out. */
function currentSeason(media: Media, now: number) {
  const out = media.episodes.filter((item) => item.season > 0 && Date.parse(item.released) <= now);
  return Math.max(1, ...out.map((item) => item.season));
}

/** The one question of a series monitor, with what each answer would do for this title. */
function ScopeChoice({
  rule,
  media,
  seen,
  now,
  change,
}: {
  rule: Rule;
  media: Media;
  seen: Seen;
  now: number;
  change: (patch: Partial<Rule>) => void;
}) {
  const current = ruleScope(rule);
  // An older monitor that stops at the episodes out when it was created matches no choice.
  const chosen = current.later ? current.scope : undefined;
  const season = current.season || currentSeason(media, now);
  return (
    <div className="scope-choice" role="radiogroup" aria-label="What to download">
      <strong>What to download</strong>
      {!chosen && (
        <small>
          This monitor was made by an older version and covers only the episodes that were out when
          it was created. Choose one of these to change that.
        </small>
      )}
      {scopes.map(({ scope, label }) => {
        const target = { scope, season };
        const sentence = scopeSentence(target, progressOf(media.episodes, target, seen, now));
        return (
          <button
            key={scope}
            type="button"
            role="radio"
            aria-checked={scope === chosen}
            className="scope-option"
            onClick={() => change(scopeFields(scope, season))}
          >
            <i aria-hidden="true" />
            <span>
              <b>{label}</b>
              <small>{sentence}</small>
            </span>
          </button>
        );
      })}
      {chosen === "season" && (
        <Field label="Season">
          <Choice
            label="Season to download"
            value={`Season ${season}`}
            options={seasonsOf(media, season).map((item) => `Season ${item}`)}
            onChange={(value) =>
              change(scopeFields("season", Number(value.replace("Season ", ""))))
            }
          />
        </Field>
      )}
    </div>
  );
}

/** Says that the title is monitored already, and whether a second monitor makes sense. */
function ExistingNotice({
  media,
  rule,
  same,
  otherSeasons,
  onOpen,
}: {
  media: Media;
  rule: Rule;
  same: boolean;
  /** The series has a season the existing monitor does not cover. */
  otherSeasons: boolean;
  onOpen: () => void;
}) {
  const what = `“${rule.name}”: ${ruleSummary(rule)} (${ruleState(rule, false).label}).`;
  const seasonal = otherSeasons && ruleScope(rule).season > 0;
  return (
    <Banner title={`${media.title} already has a monitor`} tone={same ? "warning" : "info"}>
      {what}{" "}
      {same
        ? rule.upgrade
          ? "A second upgrade monitor would look for the same files. Open that one to change it."
          : seasonal
            ? `It covers season ${ruleScope(rule).season}, which this monitor would cover too. Open it to change it, or choose One season with a different season here.`
            : "It already covers what this one would. Open it to change it."
        : "This one covers something else, so you can have both."}
      <ActionGroup align="start">
        <Button onClick={onOpen}>Open the existing monitor</Button>
      </ActionGroup>
    </Banner>
  );
}

export function RuleForm({
  mediaId,
  rule,
  targetEpisodes,
  targetSeason,
  upgradeTo,
  onClose,
}: {
  mediaId: string;
  rule?: Rule;
  targetEpisodes?: number[];
  targetSeason?: number;
  /** Starts as a quality upgrade to this target. */
  upgradeTo?: string;
  onClose: () => void;
}) {
  const preferences = useSlice("preferences");
  const library = useSlice("library");
  const rules = useSlice("rules");
  const watchStates = useSlice("watchStates");
  const indexers = useSlice("indexers");
  const noSource =
    sourceSetup(native ? preferences : { addons: previewAddons(preferences.addons) }, indexers) ===
    "none";
  const now = useNow();
  const series = mediaById(mediaId).kind === "series";
  const { titleOf, loading } = useEpisodeData(series ? [mediaId] : [], now);
  const media = series ? titleOf(mediaId) : mediaById(mediaId);
  const [form, setForm] = useState<Rule>(() => {
    // A rule restored from another device names a folder this phone does not have.
    if (rule && handheld) return { ...structuredClone(rule), destination: preferences.folder };
    if (rule) return structuredClone(rule);
    const fresh = newRule(media, preferences, { episodes: targetEpisodes, season: targetSeason });
    return upgradeTo ? retarget(fresh, media.title, { upgrade: true, quality: upgradeTo }) : fresh;
  });
  const ids = idsOf(media, mediaId);
  const files = library.filter((file) => ids.has(file.mediaId));
  const targets = targetsAbove(files, media.kind, form.upgradePicture);
  const upgradable = canUpgrade(files, media.kind);
  const [error, setError] = useState("");
  const [nameError, setNameError] = useState("");
  const [refused, setRefused] = useState("");
  const [saving, setSaving] = useState(false);
  const savePending = useRef(false);
  const [schedule, setSchedule] = useState(() => createScheduleDraft(form));
  const [discard, setDiscard] = useState(false);
  const [dirty, setDirty] = useState(false);
  const change = (patch: Partial<Rule>) => {
    setForm((s) => ({ ...s, ...patch }));
    setDirty(true);
    setError("");
    setRefused("");
  };
  const close = () => {
    if (!savePending.current) {
      if (dirty) setDiscard(true);
      else onClose();
    }
  };
  const automatic = form.scheduleMode !== "manual";
  const invalidSchedule = automatic ? scheduleError(schedule) : undefined;
  const episodesOnly = Boolean(form.episodes?.length);
  const asksScope = series && !form.upgrade && !episodesOnly;
  const seen = seenOf(ids, watchStates, library);
  const existing = rule ? [] : existingMonitors(rules, form, media, mediaById);
  // The desktop app can refuse a second monitor that this screen did not see coming.
  const refusedRule = refused ? rules.find((item) => item.name === refused) : undefined;
  const known = refusedRule ? { rule: refusedRule, same: true } : existing[0];
  const blocked = !!known?.same || !!refused;
  const cadence =
    automatic && !invalidSchedule
      ? scheduleSentence({ ...form, ...saveRuleSchedule(form, schedule) })
      : "";
  const notice =
    rule || form.upgrade || episodesOnly || blocked
      ? undefined
      : coverNotice(
          media.kind,
          ruleScope(form),
          progressOf(media.episodes, ruleScope(form), seen, now),
          seen,
          upgradable,
        );
  const open = (target: Rule) => {
    onClose();
    navigate("monitoring", target.id);
  };
  const save = async () => {
    if (!form.name.trim()) {
      setNameError("Give this monitor a name.");
      return;
    }
    if (invalidSchedule || blocked) return;
    const scheduled = { ...form, ...saveRuleSchedule(form, schedule) };
    // An upgrade monitor has no scope: it follows the season of the files it replaces.
    const { scope: _, ...upgrade } = scheduled;
    const savedForm: Rule = form.upgrade ? upgrade : scheduled;
    const created = `Monitoring ${media.title}. MoviBox checks ${scheduleSentence(savedForm)}${automatic ? " while it is running" : ""}.`;
    const action = { label: "Open monitor", run: () => navigate("monitoring", savedForm.id) };
    if (native) {
      if (savePending.current) return;
      savePending.current = true;
      setSaving(true);
      try {
        const saved = (await runBackend("rule.save", {
          ...savedForm,
          repairExistingNow: !!savedForm.subtitleExisting,
        })) as Rule;
        const repair = saved.subtitleRepair;
        notify(
          [
            rule ? "Monitor updated." : created,
            savedForm.subtitleExisting && repair && repairNote(repair),
          ]
            .filter(Boolean)
            .join(" "),
          savedForm.subtitleExisting
            ? { label: "View subtitles", run: () => viewSubtitleTasks("rule", savedForm.id) }
            : rule
              ? undefined
              : action,
        );
        if (!rule) checkSoon(savedForm);
        onClose();
      } catch (error) {
        const { message } = error as Error;
        const name = refusedFor(message);
        if (name) setRefused(name);
        else setError(message);
      } finally {
        savePending.current = false;
        setSaving(false);
      }
      return;
    }
    updateDemo((s) => saveRule(s, savedForm));
    notify(
      rule ? "Monitor updated." : `${created} Preview only: nothing is searched or downloaded.`,
      rule ? undefined : action,
    );
    onClose();
  };
  return (
    <>
      <Modal
        size="form"
        title={rule ? "Edit monitor" : `Monitor ${media.title}`}
        description={
          series
            ? "Choose what MoviBox downloads for you, in which quality, and when it checks."
            : "MoviBox downloads this movie when a release matches. Choose the quality and when it checks."
        }
        onClose={close}
        footer={
          <>
            <Button disabled={saving} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="primary"
              busy={saving}
              disabled={saving || blocked || Boolean(invalidSchedule)}
              onClick={save}
            >
              {rule ? "Save changes" : known && !blocked ? "Create anyway" : "Create monitor"}
            </Button>
          </>
        }
      >
        {refused && !refusedRule ? (
          <Banner title={`${media.title} already has a monitor`} tone="warning">
            “{refused}” already covers what this one would. Open Monitoring to change it.
            <ActionGroup align="start">
              <Button
                onClick={() => {
                  onClose();
                  navigate("monitoring");
                }}
              >
                Open Monitoring
              </Button>
            </ActionGroup>
          </Banner>
        ) : (
          known && (
            <ExistingNotice
              media={media}
              rule={known.rule}
              same={known.same}
              otherSeasons={series && seasonsOf(media, 0).length > 1}
              onOpen={() => open(known.rule)}
            />
          )
        )}
        {notice && (
          <Banner title={notice.title} tone="warning">
            {notice.text}
          </Banner>
        )}
        {noSource && (
          <Banner title="No source set up" tone="warning">
            A debrid account downloads releases but does not find them. Until you add a stream
            add-on or an indexer, this monitor has nowhere to look.
            <ActionGroup align="start">
              <Button
                onClick={() => {
                  onClose();
                  navigate("settings", "Sources & add-ons");
                }}
              >
                Add a source
              </Button>
            </ActionGroup>
          </Banner>
        )}
        {episodesOnly && (
          <Banner
            title={`Monitor ${form.episodes!.length} ${form.episodes!.length === 1 ? "episode" : "episodes"} without a source`}
          >
            Season {form.season} · {form.episodes!.length === 1 ? "Episode" : "Episodes"}{" "}
            {form.episodes!.join(", ")}. MoviBox downloads only{" "}
            {form.episodes!.length === 1 ? "this one" : "these"}, once a release is found.
          </Banner>
        )}
        {(form.upgrade || (upgradable && !episodesOnly)) && (
          <UpgradeFields
            rule={form}
            kind={media.kind}
            files={files}
            change={(patch) => {
              setForm((s) => retarget(s, media.title, patch));
              setDirty(true);
              setError("");
              setRefused("");
            }}
          />
        )}
        {asksScope && (
          <ScopeChoice rule={form} media={media} seen={seen} now={now} change={change} />
        )}
        {asksScope && loading.length > 0 && (
          <small role="status">Loading the episode list to count what is out…</small>
        )}
        {series && form.upgrade && (
          <Field label="Seasons">
            <Choice
              label="Seasons to upgrade"
              value={form.season === 0 ? "All seasons" : `Season ${form.season}`}
              options={[
                "All seasons",
                ...seasonsOf(media, form.season).map((item) => `Season ${item}`),
              ]}
              onChange={(v) =>
                change({ season: v === "All seasons" ? 0 : Number(v.replace("Season ", "")) })
              }
            />
          </Field>
        )}
        <div className="field-pair">
          <Field label={form.upgrade ? "Upgrade to" : "Quality"}>
            <Choice
              label={form.upgrade ? "Upgrade target" : "Quality"}
              value={form.quality}
              options={
                form.upgrade
                  ? [...new Set([form.quality, ...(targets.length ? targets : upgradeTargets)])]
                  : withCurrent(qualityOptions, form.quality)
              }
              onChange={(quality) => {
                setForm((s) => retarget(s, media.title, { quality }));
                setDirty(true);
                setError("");
              }}
            />
          </Field>
          <Field label="Audio language">
            <Choice
              label="Audio language"
              value={form.language}
              options={withCurrent(languageOptions, form.language)}
              onChange={(language) => change({ language })}
            />
          </Field>
        </div>
        <small className="form-hint">{audioHint}</small>
        <SettingRow
          title="When to check"
          description={
            automatic
              ? `MoviBox checks ${cadence || "on the schedule below"} while it is running.`
              : "MoviBox checks only when you press Check now. Nothing is downloaded on its own."
          }
        >
          <Tabs
            segmented
            value={automatic ? "scheduled" : "manual"}
            onChange={(mode) => change({ scheduleMode: mode as Rule["scheduleMode"] })}
            items={[
              { value: "scheduled", label: "Automatically" },
              { value: "manual", label: "Only when I ask" },
            ]}
          />
        </SettingRow>
        {automatic && (
          <ScheduleEditor
            value={schedule}
            onChange={(value) => {
              setSchedule(value);
              setDirty(true);
              setError("");
            }}
          />
        )}
        <Field
          label="Download window"
          hint={`The hours downloads may run, in ${form.timezone}. Checks can happen at any time.`}
        >
          <Choice
            label="Download window"
            value={form.window}
            options={["Any time", "Overnight · 00:00–07:00", "Evening · 18:00–23:00"]}
            onChange={(window) => change({ window })}
          />
        </Field>
        <RuleSubtitles rule={form} change={change} />
        {!handheld && (
          <Field label="Save to">
            <FolderChoice value={form.destination} onChange={(v) => change({ destination: v })} />
          </Field>
        )}
        <Field label="Name" error={nameError}>
          <Input
            value={form.name}
            onChange={(e) => {
              change({ name: e.target.value });
              setNameError("");
            }}
            aria-invalid={!!nameError}
          />
        </Field>
        {error && (
          <div role="alert">
            <Banner title="The monitor could not be saved" tone="error">
              {error}
            </Banner>
          </div>
        )}
        <Banner
          title={worded(
            "Checks happen while MoviBox is running",
            "Checks happen while MoviBox is open",
          )}
        >
          {worded(
            native
              ? "Keep MoviBox running for automatic checks. A computer that is asleep or switched off cannot check; a monitor that checks automatically can catch up when MoviBox starts again."
              : "Preview only: nothing is searched or downloaded here. The desktop app checks while it is running.",
            "When you leave MoviBox and nothing is downloading, the phone can pause it, and checks wait until you open it again. A monitor that checks automatically can catch up then.",
          )}
        </Banner>
      </Modal>
      <Presence>
        {discard && (
          <Confirm
            key="Confirm"
            title="Discard your changes?"
            description={
              rule
                ? "Your unsaved changes will be lost. The saved monitor stays as it is."
                : "Nothing has been saved yet. This monitor will not be created."
            }
            confirm="Discard changes"
            onConfirm={onClose}
            onClose={() => setDiscard(false)}
          />
        )}
      </Presence>
    </>
  );
}
