// What a series monitor covers. Every screen reads a rule's scope through `ruleScope`, so a rule
// saved before `scope` existed keeps the meaning its `future` and `season` fields had.
import type { Media, Rule } from "./types";

export type Scope = NonNullable<Rule["scope"]>;

export type RuleScope = {
  scope: Scope;
  /** The one season covered; 0 covers every season. */
  season: number;
  /** Episodes that were already out when the monitor was created. */
  earlier: boolean;
  /** Episodes that air after the monitor was created. */
  later: boolean;
};

type ScopeFields = Pick<Rule, "scope" | "future" | "season">;

export function ruleScope(rule: ScopeFields): RuleScope {
  if (rule.scope === "new") return { scope: "new", season: 0, earlier: false, later: true };
  if (rule.scope === "all") return { scope: "all", season: 0, earlier: true, later: true };
  if (rule.scope === "season")
    return { scope: "season", season: rule.season, earlier: true, later: true };
  // An older rule: `season` 0 meant every season, and without `future` it stopped at the
  // episodes that were out when it was created.
  return {
    scope: rule.season ? "season" : "all",
    season: rule.season,
    earlier: true,
    later: rule.future,
  };
}

/** The fields a rule stores for a scope, as the desktop engine expects them. */
export const scopeFields = (scope: Scope, season: number): Required<ScopeFields> => ({
  scope,
  future: true,
  season: scope === "season" ? season : 0,
});

/** Specials are never covered; a rule made for a few episodes covers only those. */
export function covers(
  rule: ScopeFields & Pick<Rule, "episodes">,
  { season, episode }: Pick<Media["episodes"][number], "season" | "episode">,
) {
  const scope = ruleScope(rule);
  return (
    season > 0 &&
    episode > 0 &&
    (!scope.season || scope.season === season) &&
    (!rule.episodes?.length || rule.episodes.includes(episode))
  );
}

/** Whether the rule downloads an episode released at `at`, given when the rule was created. */
export function includesRelease(rule: ScopeFields, at: number, createdAt: number) {
  const scope = ruleScope(rule);
  return at <= createdAt ? scope.earlier : scope.later;
}

/** What a monitor is after, in a few words: "New episodes", "Season 2", "First release". */
export function scopeName(rule: ScopeFields & Pick<Rule, "episodes">, kind: Media["kind"]) {
  if (kind === "movie") return "First release";
  const { scope, season, later } = ruleScope(rule);
  if (rule.episodes?.length)
    return `Season ${season} · ${rule.episodes.length === 1 ? `episode ${rule.episodes[0]}` : `${rule.episodes.length} episodes`}`;
  if (scope === "new") return "New episodes";
  const name = scope === "season" ? `Season ${season}` : "Every unwatched episode";
  if (later) return name;
  return scope === "season" ? `${name}, aired episodes` : "Aired episodes";
}

/** The shortest form, for the sidebar: "New", "All", "S2". */
export function scopeMark(rule: ScopeFields) {
  const { scope, season } = ruleScope(rule);
  return scope === "season" ? `S${season}` : scope === "new" ? "New" : "All";
}
