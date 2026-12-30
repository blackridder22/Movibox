import { useEffect, useRef, useState, type CSSProperties } from "react";
import { TitleArt } from "./artwork";
import { backend, native } from "./backend";
import { statusLabel } from "./download-status";
import { Calendar, Check, ChevronRight } from "./icons";
import { mediaById, registerMedia } from "./model";
import {
  allAirings,
  calendarWeeks,
  dayLabel,
  episodeCode,
  episodesIn,
  firstWeekday,
  localCopy,
  nextUp,
  quietSeries,
  ruleAirings,
  sampleEpisodes,
  waitLabel,
  weekLabel,
  type Airing,
  type Day,
  type Week,
} from "./upcoming-episodes";
import { ruleState } from "./monitoring-rules";
import { navigate, routeParam } from "./routing";
import { GroupLabel, KeyRow, Stat, Stats } from "./stage";
import { isWatched, useSlice } from "./store";
import { ActionGroup, Banner, Button, Empty, Tabs } from "./ui";
import type { Media, Rule } from "./types";
import "./monitoring-calendar.css";

const parallelLoads = 3;

export const calendarOpen = () => routeParam("view") === "calendar";

export function MonitoringViews() {
  return (
    <Tabs
      segmented
      value={calendarOpen() ? "calendar" : "rules"}
      onChange={(view) =>
        navigate("monitoring", undefined, view === "calendar" ? { view } : undefined)
      }
      items={[
        { value: "rules", label: "Monitors" },
        { value: "calendar", label: "Calendar" },
      ]}
    />
  );
}

// Details asked for in this session, by the id the rule uses: the catalog can answer with another.
const loaded = new Map<string, Media>();
const pending = new Map<string, Promise<void>>();

function loadSeries(id: string) {
  let request = pending.get(id);
  if (!request) {
    request = backend<Media>("detail", { id, kind: "series" })
      .then((media) => {
        registerMedia([media]);
        loaded.set(id, media);
      })
      .finally(() => pending.delete(id));
    pending.set(id, request);
  }
  return request;
}

const hasEpisodes = (id: string) => mediaById(id).episodes.length > 0;

/** Loads the series that have no episode data yet, a few at a time and once per session. */
export function useEpisodeData(ids: string[], now: number) {
  const [, setFinished] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const missing = native ? ids.filter((id) => !loaded.has(id) && !hasEpisodes(id)) : [];
  const loading = missing.filter((id) => !failed.includes(id));
  const key = JSON.stringify(loading);
  useEffect(() => {
    let left = false;
    const queue = JSON.parse(key) as string[];
    const work = async () => {
      for (let id = queue.shift(); id && !left; id = queue.shift()) {
        const current = id;
        try {
          await loadSeries(current);
          if (!left) setFinished((count) => count + 1);
        } catch {
          if (!left) setFailed((list) => [...list, current]);
        }
      }
    };
    for (let i = 0; i < parallelLoads; i++) void work();
    return () => {
      left = true;
    };
  }, [key]);
  const titleOf = (id: string): Media => {
    const media = mediaById(id);
    if (media.episodes.length) return media;
    return native
      ? (loaded.get(id) ?? media)
      : { ...media, episodes: sampleEpisodes(media.id, now) };
  };
  return {
    titleOf,
    loading,
    failed: missing.filter((id) => failed.includes(id)),
    retry: () => setFailed([]),
  };
}

// The day can change while the app sits in the background, so it is read again on return.
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) setNow(Date.now());
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return now;
}

const isSeries = (rule: Rule) => mediaById(rule.mediaId).kind === "series";

const openEpisode = ({ mediaId, season }: Airing) => navigate("discover", mediaId, { season });

// Downloads change several times a second; reading them here keeps that out of the calendar.
function AiredState({ airing }: { airing: Airing }) {
  const jobs = useSlice("jobs");
  const history = useSlice("history");
  const library = useSlice("library");
  const watchStates = useSlice("watchStates");
  const copy = localCopy(airing, { jobs, history, library });
  const label = {
    library: "In library",
    missing: "File missing",
    failed: "Download failed",
    none: isWatched(watchStates, airing.mediaId, airing.season, airing.episode)
      ? "Watched"
      : "Not downloaded",
  };
  const dot = { missing: "warning", failed: "error" }[copy as string];
  return (
    <span className="airing-state">
      {copy === "library" && <Check size={12} />}
      {dot && <i className={`dot ${dot}`} />}
      <span>
        Aired ·{" "}
        {copy in label
          ? label[copy as keyof typeof label]
          : statusLabel(copy as Parameters<typeof statusLabel>[0])}
      </span>
    </span>
  );
}

function UpcomingState({ airing: { rule, included } }: { airing: Airing }) {
  if (!included)
    return (
      <span
        className="airing-state"
        title="This monitor covers only the episodes that were out when it was created, so MoviBox will not download this one."
      >
        <span>Not included</span>
      </span>
    );
  const { label, dot } = ruleState(rule, false);
  return (
    <span className="airing-state">
      {/* The accent belongs to today, so a rule that simply watches gets no dot. */}
      {dot && <i className={`dot ${dot}`} />}
      <span>{label}</span>
    </span>
  );
}

function AiringCard({ airing }: { airing: Airing }) {
  const { media, title, aired, rule, included } = airing;
  const quiet = aired || !included || rule.status === "paused";
  return (
    <button
      type="button"
      className={`airing ${quiet ? "quiet" : ""}`}
      title={`${media.title} · ${episodeCode(airing)} · ${title}`}
      onClick={() => openEpisode(airing)}
    >
      <TitleArt media={media} size="w300" />
      <span className="airing-copy">
        <strong>{media.title}</strong>
        <span className="mono">{episodeCode(airing)}</span>
        <small>{title}</small>
      </span>
      {aired ? <AiredState airing={airing} /> : <UpcomingState airing={airing} />}
    </button>
  );
}

function CalendarDay({ day, now }: { day: Day; now: number }) {
  const date = new Date(day.start);
  const place = day.offset < 0 ? "past" : day.offset === 0 ? "today" : "";
  return (
    <li
      className={`calendar-day ${place} ${day.airings.length ? "" : "free"}`}
      aria-current={day.offset === 0 ? "date" : undefined}
    >
      <h3>
        <span className="calendar-day-name">{dayLabel(day.start, now, undefined, "long")}</span>
        <span className="calendar-day-date" aria-hidden="true">
          {date.toLocaleDateString([], { weekday: "short" })}
          <b>{date.getDate()}</b>
        </span>
      </h3>
      {day.airings.map((airing) => (
        <AiringCard key={airing.key} airing={airing} />
      ))}
    </li>
  );
}

function CalendarWeek({ week, now }: { week: Week; now: number }) {
  const { name, range } = weekLabel(week);
  return (
    <section
      className={`calendar-week ${episodesIn(week).length ? "" : "free"}`}
      aria-label={range ? `${name}, ${range}` : name}
    >
      <GroupLabel note={range}>{name}</GroupLabel>
      <ol>
        {week.days.map((day) => (
          <CalendarDay key={day.start} day={day} now={now} />
        ))}
      </ol>
    </section>
  );
}

function CalendarStats({
  airings,
  thisWeek,
  silent,
  series,
  loading,
  now,
}: {
  airings: Airing[];
  thisWeek: Airing[];
  silent: number;
  series: number;
  loading: boolean;
  now: number;
}) {
  const next = nextUp(airings);
  const aired = thisWeek.filter((airing) => airing.aired).length;
  return (
    <Stats>
      <Stat
        label="Next episode"
        value={next ? waitLabel(next.day, now) : loading ? "—" : "None"}
        unit={next && `${next.media.title} ${episodeCode(next)}`}
      />
      <Stat
        label="This week"
        value={thisWeek.length}
        unit={thisWeek.length === 1 ? "episode" : "episodes"}
      >
        {aired > 0 && <span className="tag">{aired} aired</span>}
      </Stat>
      <Stat label="Nothing announced" value={silent} unit={`of ${series} series`} />
    </Stats>
  );
}

/** The Calendar view of the Monitoring page: the episodes of monitored series, week by week. */
export function MonitoringCalendar({ rules, onNew }: { rules: Rule[]; onNew: () => void }) {
  const now = useNow();
  const top = useRef<HTMLDivElement>(null);
  const seriesRules = rules.filter(isSeries);
  const ids = [...new Set(seriesRules.map((rule) => rule.mediaId))];
  const { titleOf, loading, failed, retry } = useEpisodeData(ids, now);
  // Both views share the page and its scroll position; each one starts at its top.
  useEffect(() => {
    const page = top.current?.closest(".page");
    page?.scrollTo(0, 0);
    return () => page?.scrollTo(0, 0);
  }, []);
  const names = (list: string[]) => list.map((id) => mediaById(id).title).join(", ");
  const airings = allAirings(seriesRules, titleOf, now);
  const weeks = calendarWeeks(airings, now, firstWeekday(navigator.language));
  const thisWeek = episodesIn(weeks[0]!);
  const { unknown, silent } = quietSeries(seriesRules, titleOf, airings);
  const empty = unknown.filter((id) => !loading.includes(id) && !failed.includes(id));
  return (
    <div ref={top} className="calendar">
      {ids.length === 0 ? (
        <Empty
          title="No series monitored"
          description="Monitor a series to see its next episodes here."
        >
          <Button variant="primary" onClick={onNew}>
            New monitor
          </Button>
        </Empty>
      ) : (
        <>
          <CalendarStats
            airings={airings}
            thisWeek={thisWeek}
            silent={silent.length}
            series={ids.length}
            loading={loading.length > 0}
            now={now}
          />
          {!native && (
            <Banner title="Preview only">
              These are sample dates for the demo series. The desktop app uses the release dates
              from your catalog.
            </Banner>
          )}
          {loading.length > 0 && (
            <p className="calendar-loading" role="status">
              Loading episode dates for {names(loading)}…
            </p>
          )}
          {thisWeek.length || nextUp(airings) ? (
            <div className="calendar-weeks enter" style={{ "--i": 2 } as CSSProperties}>
              {weeks.map((week) => (
                <CalendarWeek key={week.start} week={week} now={now} />
              ))}
            </div>
          ) : (
            !loading.length && (
              <Empty
                title="No episodes announced"
                description="No monitored series has an episode with a release date from today on."
              />
            )
          )}
          {failed.length > 0 && (
            <Banner title="Couldn't load episode dates" tone="warning">
              {names(failed)}
              <ActionGroup>
                <Button onClick={retry}>Retry</Button>
              </ActionGroup>
            </Banner>
          )}
          {empty.length > 0 && (
            <Banner title="No episode data yet">
              {names(empty)}. Episodes appear here once the catalog lists them.
            </Banner>
          )}
        </>
      )}
    </div>
  );
}

/** One line in a series monitor's inspector: the next episode its scope has a date for. */
export function NextUp({ rule }: { rule: Rule }) {
  const now = useNow();
  const { titleOf, loading, failed } = useEpisodeData([rule.mediaId], now);
  const media = titleOf(rule.mediaId);
  const next = nextUp(ruleAirings(rule, media, now));
  const icon = <Calendar size={15} />;
  if (!next)
    return (
      <KeyRow icon={icon}>
        {loading.length
          ? "Loading episode dates…"
          : failed.length
            ? "Couldn't load episode dates"
            : media.episodes.length
              ? "No episode announced"
              : "No episode data yet"}
      </KeyRow>
    );
  const date = dayLabel(next.day, now);
  return (
    <KeyRow
      icon={icon}
      trailing={next.included ? <ChevronRight size={13} /> : "Not included"}
      label={`Next up: ${episodeCode(next)}, ${date}${next.included ? "" : ", not included in this monitor"}. Open season ${next.season}`}
      onClick={() => openEpisode(next)}
    >
      Next up: <span className="mono">{episodeCode(next)}</span> · {date}
    </KeyRow>
  );
}
