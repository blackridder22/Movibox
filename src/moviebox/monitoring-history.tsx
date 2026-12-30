import { useState } from "react";
import { native } from "./backend";
import { ChevronRight, RefreshCw } from "./icons";
import { checkLabel, parseCheck, plainResult } from "./monitoring-rules";
import { scheduleSentence } from "./schedule";
import { HistoryButtons } from "./title-details";
import { Banner, Button, Empty, Tabs } from "./ui";
import type { Rule } from "./types";

// A recorded check is a sentence without a code, so the filters go by its wording.
const failure = /unavailable|error|failed|could not|needs attention|not connected|refused/i;
const found = /^(found|added)\b|\bstarted\b|upgrade found/i;
const kind = (text: string) => (failure.test(text) ? "error" : found.test(text) ? "match" : "none");
const filters = [
  { value: "All events", label: "All checks", kind: "" },
  { value: "Matches", label: "Found something", kind: "match" },
  { value: "No match", label: "Nothing new", kind: "none" },
  { value: "Errors", label: "Problems", kind: "error" },
];

/** Every recorded check of one monitor, on its own page. */
export function CheckHistory({
  rule,
  checking,
  blocked,
  onRun,
}: {
  rule: Rule;
  checking: boolean;
  blocked: boolean;
  onRun: () => void;
}) {
  const [filter, setFilter] = useState("All events");
  const active = filters.find((item) => item.value === filter) ?? filters[0]!;
  // New checks are added at the front, so counting from the end keeps each line's identity.
  const checks = rule.history
    .map((line, index) => ({ ...parseCheck(line), id: rule.history.length - index }))
    .filter(({ text }) => !active.kind || kind(text) === active.kind);
  return (
    <section className="page monitoring-page">
      <header className="stage-bar">
        <HistoryButtons />
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href="#/monitoring">Monitoring</a>
          <ChevronRight size={13} />
          <a href={`#/monitoring/${encodeURIComponent(rule.id)}`}>{rule.name}</a>
          <ChevronRight size={13} />
          <span aria-current="page">Check history</span>
        </nav>
        <span className="spacer" />
        <Button variant="primary" busy={checking} disabled={blocked} onClick={onRun}>
          {!checking && <RefreshCw size={15} />}
          {checkLabel(rule)}
        </Button>
      </header>
      <div className="section-bar check-bar">
        <h2>Check history</h2>
        <span>Checks {scheduleSentence(rule)}</span>
        <span className="spacer" />
        <Tabs
          segmented
          value={filter}
          onChange={setFilter}
          items={filters.map(({ value, label }) => ({ value, label }))}
        />
      </div>
      <Banner title={plainResult(rule.result)} tone={rule.status === "error" ? "error" : "info"}>
        {native
          ? "What each check of this monitor found. Source addresses and account details are never recorded."
          : "Preview only: sample checks. Nothing was searched or downloaded."}
      </Banner>
      {checks.length ? (
        <ul className="check-list enter">
          {checks.map(({ when, text, id }) => {
            const dot = { error: "warning", match: "", none: "idle" }[kind(text)];
            return (
              <li key={id} className="check-row">
                <i className={`dot ${dot}`} />
                <span className="check-when">{when}</span>
                <span className="check-text">{text}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty
          title="No checks in this view"
          description={
            rule.history.length
              ? "Choose another filter to see this monitor's recorded checks."
              : "This monitor has not been checked yet."
          }
        />
      )}
    </section>
  );
}
