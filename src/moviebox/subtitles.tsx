import "./subtitles.css";
import { useMemo, useState } from "react";
import { backend, native } from "./backend";
import { Check, Subtitles } from "./icons";
import { Presence } from "./motion";
import { navigate } from "./routing";
import { SectionHead } from "./stage";
import { refreshBackend, useSlice } from "./store";
import { SubtitleTaskCard, useSubtitleChoice, viewSubtitleTasks } from "./subtitle-activity";
import { SubtitlePanel } from "./subtitle-panel";
import {
  languageCode,
  languageName,
  maxSubtitleLanguages,
  startLanguages,
  subtitleLanguageCodes,
  subtitleLanguages,
  subtitleSetup,
  toggleLanguage,
} from "./subtitle-search";
import { selectSubtitleTasks, taskGroup, taskStateLabel } from "./subtitle-tasks";
import {
  ActionGroup,
  Banner,
  Button,
  CheckBox,
  Choice,
  Field,
  IconButton,
  Modal,
  SettingRow,
  Toggle,
} from "./ui";
import type { Bundle, Job, Rule, SubtitleTask } from "./types";

export { languageName, subtitleLanguages };

const noTasks: SubtitleTask[] = [];

export function RuleSubtitles({
  rule,
  change,
}: {
  rule: Rule;
  change: (value: Partial<Rule>) => void;
}) {
  const preferences = useSlice("preferences");
  return (
    <div className="stack">
      <Field
        label="Subtitles"
        hint="Looked for separately after each download, when the video does not already have them. A missing subtitle never holds a download back."
      >
        <Choice
          label="Rule subtitles"
          value={
            rule.subtitleMode === "custom"
              ? "Custom languages"
              : rule.subtitleMode === "off"
                ? "Off"
                : "Use global settings"
          }
          options={["Use global settings", "Off", "Custom languages"]}
          onChange={(v) =>
            change({
              subtitleMode: v === "Off" ? "off" : v === "Custom languages" ? "custom" : "global",
              subtitleLanguages: rule.subtitleLanguages?.length
                ? rule.subtitleLanguages
                : [preferences.subtitleLanguage ?? "English"],
            })
          }
        />
      </Field>
      {(!rule.subtitleMode || rule.subtitleMode === "global") && !preferences.subtitlesEnabled && (
        <Banner title="Automatic subtitles are off in Settings">
          Choose Custom languages for this rule, or turn on automatic subtitles in Settings.
        </Banner>
      )}
      {(rule.subtitleMode === "custom" ||
        (rule.subtitleMode !== "off" && !!preferences.subtitlesEnabled)) &&
        !subtitleSetup(preferences).ready && (
          <Banner title="No subtitle source is connected" tone="warning">
            Until you connect OpenSubtitles or add a subtitle add-on in Settings, there is nowhere
            to look for subtitles.
          </Banner>
        )}
      {rule.subtitleMode === "custom" && (
        <Field
          label="Find missing subtitles in"
          hint="Choose up to four languages for downloads from this rule."
        >
          <div className="subtitle-language-options">
            {subtitleLanguages.map((language) => (
              <label className="row" key={language}>
                <CheckBox
                  label={language}
                  checked={(rule.subtitleLanguages ?? []).includes(language)}
                  disabled={
                    !rule.subtitleLanguages?.includes(language) &&
                    (rule.subtitleLanguages?.length ?? 0) >= maxSubtitleLanguages
                  }
                  onChange={(checked) =>
                    change({
                      subtitleLanguages: checked
                        ? [...(rule.subtitleLanguages ?? []), language]
                        : (rule.subtitleLanguages ?? []).filter((v) => v !== language),
                    })
                  }
                />
                {language}
              </label>
            ))}
          </div>
        </Field>
      )}
      {rule.subtitleMode !== "off" && (
        <SettingRow
          title="Also find missing subtitles for existing files"
          description="Looks for subtitles when you save and when this rule runs. Only this title and the selected seasons or episodes are included; videos are never downloaded again by this option."
        >
          <Toggle
            label="Also find missing subtitles for existing files"
            checked={!!rule.subtitleExisting}
            onChange={(value) => change({ subtitleExisting: value })}
          />
        </SettingRow>
      )}
    </div>
  );
}

/**
 * The way into Find subtitles. One video opens the list of subtitles to choose from; a whole
 * season starts a search for each of its videos.
 */
export function FindSubtitles({
  target,
  id,
  label = "Find subtitles",
  video,
  series,
}: {
  target: "job" | "bundle" | "library";
  id: string;
  label?: string;
  /** The video's name, shown until the search answers. */
  video?: string;
  series?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Subtitles size={15} />
        {label}
      </Button>
      <Presence>
        {open &&
          (target === "bundle" ? (
            <SeasonSubtitles key="season-subtitles" id={id} onClose={() => setOpen(false)} />
          ) : (
            <SubtitlePanel
              key="subtitle-panel"
              id={id}
              label={video}
              series={series}
              onClose={() => setOpen(false)}
            />
          ))}
      </Presence>
    </>
  );
}

/** The same way in, as an icon for a row of a list. */
export function SubtitleButton({
  id,
  video,
  series,
}: {
  id: string;
  video: string;
  series?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton label={`Find subtitles for ${video}`} onClick={() => setOpen(true)}>
        <Subtitles size={16} />
      </IconButton>
      <Presence>
        {open && (
          <SubtitlePanel
            key="subtitle-panel"
            id={id}
            label={video}
            series={series}
            onClose={() => setOpen(false)}
          />
        )}
      </Presence>
    </>
  );
}

type Started = { queued: number; videos: number };

function SeasonSubtitles({ id, onClose }: { id: string; onClose: () => void }) {
  const preferences = useSlice("preferences");
  const [languages, setLanguages] = useState(() => startLanguages(preferences.subtitleLanguage));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [started, setStarted] = useState<Started | "preview" | null>(null);
  const setup = subtitleSetup(preferences);
  const names = languages.map(languageName).join(", ");
  const start = async () => {
    setBusy(true);
    setError("");
    setStarted(null);
    try {
      if (!native) {
        setStarted("preview");
        return;
      }
      setStarted((await backend("subtitles.find", { target: "bundle", id, languages })) as Started);
      void refreshBackend(true).catch(() => {});
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Find subtitles for this season"
      description="Looks for subtitles for every finished video of the season. Videos are not downloaded again."
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {started ? "Done" : "Cancel"}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={busy || (native && !setup.ready)}
            onClick={() => void start()}
          >
            Look for subtitles
          </Button>
        </>
      }
    >
      <Field label="Languages" hint="Choose up to four.">
        <div className="subtitle-bulk-languages" role="group" aria-label="Subtitle languages">
          {subtitleLanguageCodes.map((code) => {
            const selected = languages.includes(code);
            return (
              <button
                key={code}
                type="button"
                className={`chip ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                disabled={
                  busy ||
                  (selected ? languages.length === 1 : languages.length >= maxSubtitleLanguages)
                }
                onClick={() => setLanguages((current) => toggleLanguage(current, code))}
              >
                {selected && <Check size={13} />}
                {languageName(code)}
              </button>
            );
          })}
        </div>
      </Field>
      {native && !setup.ready && (
        <Banner tone="warning" title="No subtitle source is connected">
          <p>
            There is nowhere to look yet. Connect OpenSubtitles, or add an add-on that offers
            subtitles.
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
          </ActionGroup>
        </Banner>
      )}
      {started === "preview" && (
        <Banner title="Preview only">
          <p role="status">
            Nothing was searched. The desktop app would now look for {names} subtitles for each
            video of the season and save the best match beside it.
          </p>
        </Banner>
      )}
      {started && started !== "preview" && (
        <Banner title={started.queued ? "Looking now" : "Nothing new to look for"} tone="success">
          <p role="status">
            {started.queued
              ? `Looking for ${names} subtitles for ${started.videos} ${started.videos === 1 ? "video" : "videos"}. This continues in the background, and the best match is saved beside each video.`
              : `All ${started.videos} videos already have these subtitles, or a search for them is already running.`}
          </p>
          <ActionGroup align="start">
            <Button
              onClick={() => {
                onClose();
                viewSubtitleTasks("bundle", id);
              }}
            >
              View progress
            </Button>
          </ActionGroup>
        </Banner>
      )}
      {error && (
        <Banner tone="error" title="The search could not start">
          <p role="alert">{error}</p>
        </Banner>
      )}
    </Modal>
  );
}

/** Each language's state for one video, as buttons that open Find subtitles for it. */
export function SubtitleStatus({ subtitles }: { subtitles?: Job["subtitles"] }) {
  const { choose, panel } = useSubtitleChoice();
  return (
    <>
      {subtitles?.map((task) => (
        <Button
          key={task.id}
          variant="ghost"
          className={taskGroup(task) === "attention" ? "warning" : undefined}
          onClick={() => choose(task)}
          aria-label={`${languageName(task.language)} subtitles: ${taskStateLabel(task)}. Open Find subtitles`}
        >
          {languageName(task.language)} · {taskStateLabel(task)}
        </Button>
      ))}
      {panel}
    </>
  );
}

/** The subtitles of one video inside its inspector: one quiet card per language. */
export function VideoSubtitles({ id }: { id: string }) {
  const all = useSlice("subtitleTasks") ?? noTasks;
  const tasks = useMemo(() => selectSubtitleTasks(all, "job", id), [all, id]);
  const { choose, panel } = useSubtitleChoice();
  return (
    <>
      {tasks.length > 0 && (
        <>
          <SectionHead>Subtitles</SectionHead>
          <div className="subtitle-video">
            {tasks.map((task) => (
              <SubtitleTaskCard key={task.id} task={task} compact onChoose={choose} />
            ))}
          </div>
        </>
      )}
      {panel}
    </>
  );
}

export function BundleHealth({ bundle }: { bundle: Bundle }) {
  if (!bundle.health) return null;
  return (
    <div className="bundle-health">
      <span>
        Videos {bundle.health.videos}/{bundle.health.total}
      </span>
      {bundle.health.subtitles.map((s) => (
        <span
          key={s.language}
          className={s.ready === s.total ? "success" : s.failed ? "warning" : "muted"}
        >
          {languageName(languageCode(s.language) || s.language)} subtitles {s.ready}/{s.total}
          {[
            s.failed && `${s.failed} ${s.failed === 1 ? "needs" : "need"} you`,
            s.waiting && `${s.waiting} still looking`,
            s.missing && `${s.missing} not found`,
          ]
            .filter(Boolean)
            .map((part) => ` · ${part}`)
            .join("")}
        </span>
      ))}
      <ActionGroup>
        <Button onClick={() => viewSubtitleTasks("bundle", bundle.id)}>
          View subtitle progress
        </Button>
        <FindSubtitles target="bundle" id={bundle.id} />
      </ActionGroup>
    </div>
  );
}
