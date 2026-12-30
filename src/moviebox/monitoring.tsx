import { useState, type CSSProperties } from "react";
import { native, useCatalog } from "./backend";
import { worded } from "./device";
import { Plus, RefreshCw } from "./icons";
import { catalog, mediaById, saveRule } from "./model";
import { MonitoringCalendar, MonitoringViews, calendarOpen } from "./monitoring-calendar";
import { useRuleChecks } from "./monitoring-checks";
import { CheckHistory } from "./monitoring-history";
import { RuleInspector } from "./monitoring-inspector";
import { FoundShelf, RuleRow, RuleStats } from "./monitoring-list";
import { checkLabel, isWatching, ruleGroup, ruleGroups } from "./monitoring-rules";
import { Presence } from "./motion";
import { usePhone } from "./phone";
import { leaveTo, navigate, routeParam } from "./routing";
import { GroupLabel, StageBar } from "./stage";
import { notify, updateDemo, useSlice } from "./store";
import { Banner, Button, Confirm, Drawer, Empty, Input, Modal, Tabs } from "./ui";
import type { Rule } from "./types";
import "./monitoring.css";

export { RuleForm } from "./monitoring-form";

type Kind = "all" | "series" | "movie";

export function Monitoring({
  detail,
  onNew,
  onEdit,
}: {
  detail?: string;
  onNew: () => void;
  onEdit: (r: Rule) => void;
}) {
  const allRules = useSlice("rules");
  const scenario = useSlice("scenario");
  const checks = useRuleChecks();
  const phone = usePhone();
  const [kind, setKind] = useState<Kind>("all");
  const [remove, setRemove] = useState<Rule | null>(null);
  const rule = allRules.find((r) => r.id === detail);
  const all = scenario === "empty" ? [] : allRules;
  const count = (value: Kind) =>
    all.filter((r) => value === "all" || mediaById(r.mediaId).kind === value).length;
  const rules = all.filter((r) => kind === "all" || mediaById(r.mediaId).kind === kind);
  const toggle = (r: Rule) => {
    updateDemo((s) =>
      saveRule(s, {
        ...r,
        status: r.status === "paused" ? "active" : "paused",
        result: r.status === "paused" ? "Waiting for next check" : "Paused by you",
      }),
    );
    notify(
      r.status === "paused"
        ? "Monitor resumed."
        : "Monitor paused. Nothing is checked or downloaded for it until you resume it.",
    );
  };
  const openHistory = (r: Rule) => navigate("monitoring", r.id, { view: "history" });
  const isBlocked = (r: Rule) => checks.busy && !checks.isChecking(r);
  const history = !!rule && routeParam("view") === "history";
  const calendar = !rule && calendarOpen();
  return (
    <>
      {history ? (
        <CheckHistory
          key={rule.id}
          rule={rule}
          checking={checks.isChecking(rule)}
          blocked={isBlocked(rule)}
          onRun={() => checks.run(rule)}
        />
      ) : (
        <section key="monitoring" className="page monitoring-page">
          <StageBar title="Monitoring">
            <MonitoringViews />
            {!calendar && (
              <Tabs
                segmented
                value={kind}
                onChange={(value) => setKind(value as Kind)}
                items={[
                  { value: "all", label: "All", count: count("all") },
                  { value: "series", label: "Series", count: count("series") },
                  { value: "movie", label: "Movies", count: count("movie") },
                ]}
              />
            )}
            <span className="spacer" />
            <Button
              variant="ghost"
              busy={!!checks.progress}
              disabled={checks.busy || !all.some(isWatching)}
              onClick={checks.runAll}
            >
              {!checks.progress && <RefreshCw size={15} />}
              {checks.progress ?? (phone ? "Check all" : "Check all now")}
            </Button>
            <Button aria-label={phone ? "New monitor" : undefined} onClick={onNew}>
              <Plus size={15} />
              {phone ? "New" : "New monitor"}
            </Button>
          </StageBar>
          {!calendar && all.length > 0 && <RuleStats rules={all} />}
          {calendar ? (
            // Upgrade rules never download new episodes, so they have no dates to show.
            <MonitoringCalendar rules={all.filter((r) => !r.upgrade)} onNew={onNew} />
          ) : rules.length ? (
            <div className="rule-groups enter" style={{ "--i": 2 } as CSSProperties}>
              {ruleGroups.map(({ id, label }) => {
                const group = rules.filter((r) => ruleGroup(r) === id);
                if (!group.length) return null;
                return (
                  <section key={id} className="rule-group" aria-label={label}>
                    <GroupLabel note={group.length}>{label}</GroupLabel>
                    <div className="row-list">
                      {group.map((r) => (
                        <RuleRow
                          key={r.id}
                          rule={r}
                          selected={r.id === detail}
                          checking={checks.isChecking(r)}
                          onOpen={() => navigate("monitoring", r.id)}
                          onToggle={() => toggle(r)}
                          actions={[
                            { label: "View details", run: () => navigate("monitoring", r.id) },
                            { label: "Edit monitor", run: () => onEdit(r) },
                            {
                              label: r.status === "paused" ? "Resume" : "Pause",
                              run: () => toggle(r),
                            },
                            {
                              label: checkLabel(r),
                              run: () => checks.run(r),
                              disabled: checks.busy || r.running,
                            },
                            { label: "Delete monitor", run: () => setRemove(r), danger: true },
                          ]}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            <Empty
              title="Nothing to monitor here"
              description="Monitor a movie or a series and MoviBox downloads it for you when a release matches."
            >
              <Button variant="primary" onClick={onNew}>
                New monitor
              </Button>
            </Empty>
          )}
          {!calendar && all.length > 0 && <FoundShelf />}
          <Banner
            title={worded(
              "Checks run while MoviBox is running",
              "Checks run while MoviBox is open",
            )}
          >
            {worded(
              native
                ? "Keep MoviBox running for automatic checks. A monitor set to check only when you ask waits for Check now; the others can catch up when MoviBox starts again."
                : "Preview only: these monitors are samples. Nothing is searched or downloaded here.",
              "When you leave MoviBox and nothing is downloading, the phone can pause it, and checks wait until you open it again. A monitor set to check only when you ask waits for Check now; the others catch up then.",
            )}
          </Banner>
        </section>
      )}
      <Presence>
        {rule && !history && (
          <Drawer
            key="Drawer"
            bare
            title={`${rule.name} monitor`}
            onClose={() => leaveTo("monitoring")}
          >
            <RuleInspector
              rule={rule}
              checking={checks.isChecking(rule)}
              blocked={isBlocked(rule)}
              onRun={() => checks.run(rule)}
              onToggle={() => toggle(rule)}
              onEdit={() => onEdit(rule)}
              onHistory={() => openHistory(rule)}
              onDelete={() => setRemove(rule)}
              onClose={() => leaveTo("monitoring")}
            />
          </Drawer>
        )}
      </Presence>
      <Presence>
        {remove && (
          <Confirm
            key="Confirm"
            title="Delete this monitor?"
            description={worded(
              `MoviBox will stop checking for ${remove.name}. Downloads already started and files on disk are kept.`,
              `MoviBox will stop checking for ${remove.name}. Downloads already started and files on this phone are kept.`,
            )}
            confirm="Delete monitor"
            onClose={() => setRemove(null)}
            onConfirm={() => {
              updateDemo((s) => ({ ...s, rules: s.rules.filter((r) => r.id !== remove.id) }));
              if (detail === remove.id) navigate("monitoring");
              notify("Monitor deleted. Downloads and files were kept.");
            }}
          />
        )}
      </Presence>
    </>
  );
}
export function NewRulePicker({
  onSelect,
  onClose,
}: {
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const movies = useCatalog("movie", query);
  const series = useCatalog("series", query);
  const choices = native ? [...movies.items, ...series.items] : catalog;
  return (
    <Modal
      title="New monitor"
      description="Choose the movie or series MoviBox should download for you."
      onClose={onClose}
    >
      <Input
        aria-label="Find a title to monitor"
        placeholder="Search titles"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="title-picker">
        {native && (movies.loading || series.loading) && <small>Searching titles…</small>}
        {native && (movies.error || series.error) && (
          <Banner title="Search unavailable">{movies.error || series.error}</Banner>
        )}
        {choices
          .filter((m) => m.title.toLowerCase().includes(query.toLowerCase()))
          .map((m) => (
            <button className="picker-row" key={m.id} onClick={() => onSelect(m.id)}>
              <img src={m.poster} alt="" />
              <span>
                {m.title}
                <small>
                  {m.year} · {m.kind}
                </small>
              </span>
              <Plus size={16} />
            </button>
          ))}
      </div>
    </Modal>
  );
}
