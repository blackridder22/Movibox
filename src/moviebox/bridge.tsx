import { useMemo, useState } from "react";
import { backend, useBackgroundSearch, type SourceSearchReport } from "./backend";
import { worded } from "./device";
import { navigate } from "./routing";
import { SearchNotes } from "./source-list";
import { describeSource, failureLine, mergeReports } from "./source-rows";
import { sourceSetup } from "./source-setup";
import { notify, runBackend, useSlice } from "./store";
import { ActionGroup, Banner, Button, CheckBox, Modal } from "./ui";
import type { BundleRow, Media } from "./types";

const statusWords: Record<BundleRow["status"], { label: string; tag: string; note: string }> = {
  existing: { label: "Already have it", tag: "", note: "Already in your library or your queue." },
  ready: { label: "Ready", tag: "tag-primary", note: "" },
  pending: {
    label: "Needs preparing",
    tag: "tag-warning",
    note: "Your debrid account fetches this release first. MoviBox then checks that it holds this episode.",
  },
  missing: {
    label: "Not found",
    tag: "",
    note: "None of your sources has this episode in the quality and audio you asked for.",
  },
};

type Plan = {
  id: string;
  rows: BundleRow[];
  sourceCount: number;
  totalBytes: number;
  warnings: string[];
  reports: SourceSearchReport[];
};
export function BundleReview({
  media,
  season,
  episodes,
  method,
  destination,
  onClose,
  onMonitor,
  searchId,
}: {
  searchId?: string;
  media: Media;
  season: number;
  episodes: number[];
  method: string;
  destination: string;
  onClose: () => void;
  onMonitor: (id: string, episodes: number[], season: number) => void;
}) {
  const preferences = useSlice("preferences");
  const indexers = useSlice("indexers");
  const [preparedPlan, setPlan] = useState<Plan>();
  const [actionError, setError] = useState("");
  const [actionBusy, setBusy] = useState("");
  const [monitor, setMonitor] = useState(true);
  const search = useBackgroundSearch<Plan>(
    "bundle",
    {
      id: media.id,
      season,
      episodes,
      method,
      quality: preferences.quality,
      language: preferences.language,
    },
    destination,
    searchId,
  );
  const plan = preparedPlan?.id === search.task?.result?.id ? preparedPlan : search.task?.result;
  const error = actionError || search.error;
  const busy = search.loading ? "search" : actionBusy;
  const report = useMemo(() => mergeReports(plan?.reports ?? []), [plan]);
  const found = useMemo(
    () => new Map(report?.sources.map((source) => [source.id, describeSource(source)])),
    [report],
  );
  // Without an add-on or indexer to ask, every episode comes back "not found" for no visible reason.
  const noSource =
    report?.state === "missing_provider" ||
    (!busy && !plan?.sourceCount && sourceSetup(preferences, indexers) === "none");
  const failure = report && !plan?.sourceCount ? failureLine(report) : "";
  const close = () => {
    if (search.loading)
      notify("Search continues in the background.", {
        label: "View searches",
        run: () => navigate("downloads"),
      });
    onClose();
  };
  const ready = plan?.rows.filter((r) => r.status === "ready") ?? [];
  const pending = plan?.rows.filter((r) => r.status === "pending") ?? [];
  const unresolved =
    plan?.rows
      .filter((r) => r.status === "missing" || r.status === "pending")
      .map((r) => r.episode) ?? [];
  const prepare = async () => {
    if (!plan || busy) return;
    setBusy("prepare");
    setError("");
    try {
      setPlan(await backend<Plan>("bundle.prepare", { id: plan.id }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const queue = async (wait = false) => {
    if (!plan || busy) return;
    setBusy("queue");
    setError("");
    try {
      await runBackend(wait ? "bundle.wait" : "bundle.enqueue", { id: plan.id, destination });
      notify(
        wait
          ? "Bundle queued for background preparation."
          : `${ready.length} episodes queued as one bundle.`,
        {
          label: "View downloads",
          run: () => navigate("downloads"),
        },
      );
      onClose();
      const remaining = wait
        ? plan.rows.filter((r) => r.status === "missing").map((r) => r.episode)
        : unresolved;
      if (monitor && remaining.length) onMonitor(media.id, remaining, season);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <Modal
      wide
      title="Review season bundle"
      description={`${media.title} · Season ${season} · ${episodes.length} selected`}
      onClose={() => {
        if (busy !== "queue" && busy !== "prepare") close();
      }}
      footer={
        <>
          <Button disabled={busy === "queue" || busy === "prepare"} onClick={close}>
            Back
          </Button>
          <Button
            disabled={!!busy}
            onClick={() => {
              setBusy("");
              setError("");
              setPlan(undefined);
              search.retry();
            }}
          >
            Find sources again
          </Button>
          {search.loading && search.task && (
            <Button onClick={() => void search.cancel().catch((e: Error) => setError(e.message))}>
              Cancel search
            </Button>
          )}
          {pending.length > 0 && (
            <Button busy={busy === "prepare"} disabled={!!busy} onClick={prepare}>
              Prepare {pending.length} now
            </Button>
          )}
          <Button
            variant="primary"
            busy={busy === "queue"}
            disabled={!!busy || (!ready.length && !pending.length)}
            onClick={() => void queue(pending.length > 0)}
          >
            {pending.length ? "Queue and wait" : `Queue ${ready.length} ready episodes`}
          </Button>
        </>
      }
    >
      <div className="stack" aria-busy={!!busy}>
        {noSource ? (
          <Banner title="No source set up" tone="warning">
            <p>
              MoviBox searches the add-ons and indexers you add, and none is set up to find
              downloads. Add one in Settings, then find sources again.
            </p>
            <ActionGroup align="start">
              <Button onClick={() => navigate("settings", "Sources & add-ons")}>
                Add a source
              </Button>
            </ActionGroup>
          </Banner>
        ) : (
          <Banner
            title={
              busy === "search"
                ? "Searching season packs and episodes…"
                : `${ready.length} ready · ${pending.length} need preparing · ${unresolved.length - pending.length} not found`
            }
          >
            {plan
              ? `${plan.sourceCount} ${plan.sourceCount === 1 ? "release" : "releases"} · ${plan.totalBytes ? `${(plan.totalBytes / 1e9).toFixed(2)} GB` : "size unknown"}. Each file is saved once. The audio language is what the release states; MoviBox does not open the file to check.`
              : "Asking your add-ons and indexers. You can leave this view; the results stay in Downloads. Nothing is sent to your debrid account by this search."}
          </Banner>
        )}
        {failure && !noSource && (
          <Banner title="Your sources could not be searched" tone="error">
            {failure} Find sources again, or check the source in Settings.
          </Banner>
        )}
        {error && (
          <Banner title="This needs your attention" tone="error">
            {error}
          </Banner>
        )}
        {plan?.warnings.map((w, i) => (
          <Banner key={`${i}-${w}`} title="Before continuing" tone="warning">
            {w}
          </Banner>
        ))}
        {pending.length > 0 && (
          <p className="muted">
            {worded(
              "Preparing can make your debrid account fetch a whole release. Queue and wait carries on in the background, even after a restart. Only the episodes you selected are saved to your folder.",
              "Preparing can make your debrid account fetch a whole release. Queue and wait carries on after a restart. Only the episodes you selected are saved on this phone.",
            )}
          </p>
        )}
        <div className="episode-matches">
          {plan?.rows.map((row) => {
            const words = statusWords[row.status] ?? statusWords.missing;
            const view = row.sourceId ? found.get(row.sourceId) : undefined;
            const scope = row.pack ? "Season pack" : "Single episode";
            return (
              <div className="episode-match bridge-match" key={row.episode}>
                <div className="row">
                  <strong>
                    S{String(season).padStart(2, "0")}E{String(row.episode).padStart(2, "0")}
                  </strong>
                  <span className="spacer">{row.title}</span>
                  <span className={`tag ${words.tag}`}>{words.label}</span>
                </div>
                {view ? (
                  <small>
                    {[scope, view.headline, view.audio, `from ${view.origin.name}`].join(" · ")}
                  </small>
                ) : (
                  row.sourceName && (
                    <small>
                      {[scope, row.sourceName, row.quality].filter(Boolean).join(" · ")}
                    </small>
                  )
                )}
                {view?.releaseTitle && (
                  <small className="mono" title={view.releaseTitle}>
                    {view.releaseTitle}
                  </small>
                )}
                {row.filename && <small title={row.filename}>File: {row.filename}</small>}
                {words.note && <small>{words.note}</small>}
              </div>
            );
          })}
        </div>
        {!!unresolved.length && (
          <label className="row">
            <CheckBox
              label="Monitor the episodes that were not found"
              checked={monitor}
              onChange={setMonitor}
            />
            Monitor the episodes that were not found, after queuing
          </label>
        )}
        {report && !noSource && <SearchNotes report={report} logs={false} />}
      </div>
    </Modal>
  );
}
