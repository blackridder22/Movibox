import { useMemo } from "react";
import { TitleArt } from "./artwork";
import { Shelf } from "./discover-home";
import { native } from "./backend";
import { mediaById } from "./model";
import {
  isScheduled,
  isWatching,
  lastChecked,
  nextCheck,
  nextCheckLabel,
  ruleGroup,
  ruleLine,
  ruleState,
  recentFinds,
  ruleSummary,
} from "./monitoring-rules";
import { navigate } from "./routing";
import { useSlice } from "./store";
import { ListRow, Pips, RowActions, RowMain, Stat, Stats } from "./stage";
import { Actions, Toggle, type MenuAction } from "./ui";
import type { Rule } from "./types";

const maxPips = 5;
const maxCards = 20;

// Finds follow downloads, which change far more often than rules. Reading them here keeps
// download progress from rendering the whole list of monitors.
function useRecentFinds() {
  const jobs = useSlice("jobs");
  const history = useSlice("history");
  return useMemo(() => recentFinds({ jobs, history }), [jobs, history]);
}

export function RuleStats({ rules }: { rules: Rule[] }) {
  const finds = useRecentFinds().length;
  const watching = rules.filter(isWatching).length;
  const pips = Math.min(watching, maxPips);
  const waiting = rules.filter((rule) => ruleGroup(rule) === "needs").length;
  const next = nextCheck(rules);
  return (
    <Stats>
      <Stat label="Next check" value={next.value} unit={next.unit}>
        {/* Lit pips are the share of watching monitors that check on their own schedule. */}
        {pips > 0 && (
          <Pips
            total={pips}
            on={Math.round((rules.filter(isScheduled).length / watching) * pips)}
          />
        )}
      </Stat>
      <Stat label="Found this week" value={finds} unit={finds === 1 ? "release" : "releases"} />
      <Stat label="Needs you" value={waiting} unit={waiting === 1 ? "monitor" : "monitors"}>
        {waiting > 0 && (
          <span className="tag tag-warning">
            <i className="dot warning" />
            Action needed
          </span>
        )}
      </Stat>
    </Stats>
  );
}

export function RuleRow({
  rule,
  selected,
  checking,
  onOpen,
  onToggle,
  actions,
}: {
  rule: Rule;
  selected: boolean;
  checking: boolean;
  onOpen: () => void;
  onToggle: () => void;
  actions: MenuAction[];
}) {
  const state = ruleState(rule, checking);
  const { text, fact, line } = ruleLine(rule, checking);
  return (
    <ListRow className="rule-row" selected={selected} dim={rule.status === "paused"}>
      <RowMain
        title={rule.name}
        subtitle={ruleSummary(rule)}
        poster={mediaById(rule.mediaId).poster}
        label={`${rule.name}. ${ruleSummary(rule)}. ${state.label}. ${line}`}
        onOpen={onOpen}
      />
      <div className="list-row-body">
        <span className={`tag ${state.tag}`}>
          {state.dot !== undefined && <i className={`dot ${state.dot}`} />}
          {state.label}
        </span>
        <em title={line}>
          <span>{text}</span>
          {fact && <span className="rule-fact">{fact}</span>}
        </em>
      </div>
      <span
        className="list-row-aside"
        title={`Last check: ${lastChecked(rule)}. Next check: ${nextCheckLabel(rule, native)}`}
      >
        {lastChecked(rule)}
      </span>
      <RowActions>
        <Toggle
          label={`${rule.name} is on`}
          checked={rule.status !== "paused"}
          onChange={onToggle}
        />
        <Actions label={`Actions for ${rule.name}`} items={actions} />
      </RowActions>
    </ListRow>
  );
}

export function FoundShelf() {
  const finds = useRecentFinds();
  if (!finds.length) return null;
  return (
    <Shelf
      title="Found this week"
      note={`${finds.length} ${finds.length === 1 ? "release" : "releases"}`}
      action="History"
      index={3}
      onSeeAll={() => navigate("history")}
    >
      {finds.slice(0, maxCards).map((find) => {
        const media = mediaById(find.mediaId);
        return (
          <button
            key={find.id}
            className="wide-card"
            aria-label={`${media.title}, ${find.tag}. ${find.state}`}
            onClick={() => navigate(find.page, find.detail)}
          >
            <span className="wide-wrap">
              <TitleArt media={media} size="w300" />
              <span className="tag tag-dark">{find.tag}</span>
            </span>
            <span className="poster-title">{media.title}</span>
            <small>
              <i className={`dot ${find.dot}`} />
              {find.state}
            </small>
          </button>
        );
      })}
    </Shelf>
  );
}
