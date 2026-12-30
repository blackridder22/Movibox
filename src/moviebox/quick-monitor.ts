import { backend, native } from "./backend";
import { mediaById, saveRule } from "./model";
import { refusedFor } from "./monitoring-plan";
import { newRule, rulesFor } from "./rule-defaults";
import { refreshBackend, updateDemo } from "./store";
import type { Media, Preferences, Rule } from "./types";

/** A new monitor's first check, right away instead of at its next scheduled time. */
export function checkSoon(rule: Rule) {
  if (!native || rule.scheduleMode === "manual") return;
  void backend("rule.run", { id: rule.id })
    .then(() => refreshBackend(true))
    // The monitor is saved either way; it is checked at its next scheduled time.
    .catch(() => {});
}

/**
 * Saves one monitor per title with the user's defaults. A title that already has one is left as
 * it is and counted in `kept`; any other failure stops the run.
 */
export async function createMonitors(titles: Media[], preferences: Preferences, rules: Rule[]) {
  const created: Rule[] = [];
  let kept = 0;
  let error = "";
  for (const media of titles) {
    if (rulesFor(rules, media, mediaById).some((rule) => !rule.upgrade)) {
      kept++;
      continue;
    }
    const rule = newRule(media, preferences);
    if (native) {
      try {
        await backend("rule.save", rule);
      } catch (e) {
        const { message } = e as Error;
        if (refusedFor(message)) {
          kept++;
          continue;
        }
        error = message;
        break;
      }
    } else updateDemo((state) => saveRule(state, rule));
    created.push(rule);
  }
  if (native) await refreshBackend(true).catch(() => {});
  // One monitor is checked at once; the scheduler works through several, two at a time.
  if (created.length === 1) checkSoon(created[0]!);
  return { created, kept, error };
}
