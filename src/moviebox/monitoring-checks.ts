import { useEffect, useRef, useState } from "react";
import { native } from "./backend";
import { mediaById, saveRule } from "./model";
import { isWatching } from "./monitoring-rules";
import { notify, runBackend, updateDemo, useSlice } from "./store";
import { demoUpgradeCheck } from "./upgrades";
import type { DemoState, Rule } from "./types";

function recordDemoCheck(state: DemoState, id: string) {
  const latest = state.rules.find((rule) => rule.id === id);
  if (!latest) return state;
  const error = state.scenario === "provider-error" || !state.preferences.provider;
  const files = state.library.filter((file) => file.mediaId === latest.mediaId);
  const upgrade =
    latest.upgrade && !error
      ? demoUpgradeCheck(latest, files, mediaById(latest.mediaId).kind)
      : undefined;
  // A monitor that already reports what its last check found keeps saying it: the preview
  // searches nothing, so it has nothing truer to say.
  const result = error
    ? "Your debrid account is not connected. Connect it to keep checking."
    : latest.resultCode
      ? latest.result
      : "Preview check finished. Nothing was searched.";
  return saveRule(state, {
    ...latest,
    status: error ? "error" : latest.status,
    result,
    ...(error && { resultCode: "needs_provider" }),
    ...upgrade,
    lastCheckedAt: Date.now(),
    history: [
      `${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${error ? "Debrid account not connected" : (upgrade?.result ?? "Preview check: nothing was searched or downloaded")}`,
      ...latest.history,
    ],
  });
}

/** Runs a monitor's check now, or every watching monitor's one after another. */
export function useRuleChecks() {
  const rules = useSlice("rules");
  const [checking, setChecking] = useState<string | null>(null);
  const [sweep, setSweep] = useState<{ at: number; total: number } | null>(null);
  const latest = useRef(rules);
  const mounted = useRef(false);
  const waiting = useRef<(() => void) | null>(null);

  useEffect(() => {
    latest.current = rules;
    if (!rules.some((rule) => rule.running)) waiting.current?.();
  }, [rules]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      waiting.current?.();
    };
  }, []);

  const start = async (rule: Rule) => {
    setChecking(rule.id);
    try {
      if (native) await runBackend("rule.run", { id: rule.id });
      else {
        await new Promise((resolve) => window.setTimeout(resolve, 650));
        updateDemo((state) => recordDemoCheck(state, rule.id));
      }
    } catch {
      // runBackend has already told the user why the check did not start.
    }
    setChecking(null);
  };

  // A native check only starts here; it is over once the backend reports the rule as idle.
  const settled = async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    if (!mounted.current || !latest.current.some((rule) => rule.running)) return;
    await new Promise<void>((resolve) => {
      waiting.current = resolve;
    });
    waiting.current = null;
  };

  const run = async (rule: Rule) => {
    if (checking || sweep || rule.running) return;
    await start(rule);
    if (!native) notify("Preview check finished. Nothing was searched or downloaded.");
  };

  // A paused monitor is never checked behind the user's back: resuming is the stated first step.
  const resume = async ({ id }: Rule) => {
    const rule = latest.current.find((item) => item.id === id);
    if (checking || sweep || !rule || rule.running) return;
    const next: Rule = { ...rule, status: "active", result: "Waiting for next check" };
    if (native) {
      try {
        await runBackend("rule.save", next);
      } catch {
        return;
      }
    } else updateDemo((state) => saveRule(state, next));
    await run(next);
  };

  // The scheduler never runs more than two checks at once, so a sweep waits for each to finish.
  const runAll = async () => {
    const ids = rules.filter(isWatching).map((rule) => rule.id);
    if (checking || sweep || !ids.length) return;
    if (native && ids.length > 1)
      notify("Checking monitors one at a time. Keep Monitoring open until they finish.");
    for (const [index, id] of ids.entries()) {
      setSweep({ at: index + 1, total: ids.length });
      await settled();
      if (!mounted.current) return;
      const rule = latest.current.find((item) => item.id === id);
      if (rule && isWatching(rule)) await start(rule);
    }
    await settled();
    if (!mounted.current) return;
    setSweep(null);
    notify(
      native
        ? "All monitors checked."
        : "Preview checks finished. Nothing was searched or downloaded.",
    );
  };

  return {
    /** A check is being started, or a sweep is under way: no other check can begin. */
    busy: checking !== null || sweep !== null,
    isChecking: (rule: Rule) => checking === rule.id || !!rule.running,
    /** Checks now; a paused monitor is resumed first, as its button says. */
    run: (rule: Rule) => void (rule.status === "paused" ? resume(rule) : run(rule)),
    runAll: () => void runAll(),
    progress: sweep && `Checking ${sweep.at} of ${sweep.total}`,
  };
}
