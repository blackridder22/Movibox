use super::{flag, now, strv, Runtime};
use crate::acquisition::AcquisitionState;
use chrono::{TimeZone, Timelike};
use serde_json::{json, Value};
use std::str::FromStr;
use tauri::{AppHandle, Emitter, Manager};

pub(super) fn next_rule_check(rule: &Value, after: i64) -> Result<Option<i64>, String> {
    match rule.get("scheduleMode") {
        Some(Value::String(mode)) if mode == "manual" => Ok(None),
        None | Some(Value::Null) => next_check(rule, after).map(Some),
        Some(Value::String(mode)) if mode == "scheduled" => next_check(rule, after).map(Some),
        _ => Err("Choose manual-only or scheduled checks".into()),
    }
}

fn rule_due(rule: &Value, at: i64) -> bool {
    strv(rule, "scheduleMode") != "manual"
        && !flag(rule, "running")
        && matches!(strv(rule, "status"), "active" | "error")
        && rule["nextCheckAt"].as_i64().is_some_and(|next| next <= at)
}

fn recover_rule(rule: &mut Value, at: i64) {
    if flag(rule, "running") {
        rule["running"] = json!(false);
        rule["nextCheckAt"] = if strv(rule, "scheduleMode") == "manual" {
            Value::Null
        } else {
            json!(at)
        };
        if strv(rule, "scheduleMode") == "manual" {
            rule["result"] =
                json!("The last check was interrupted. Check again when you are ready.");
        }
    }
}

pub(super) fn next_check(rule: &Value, after: i64) -> Result<i64, String> {
    let zone = chrono_tz::Tz::from_str(strv(rule, "timezone"))
        .map_err(|_| "Choose a valid IANA timezone")?;
    let expression = match strv(rule, "frequency") {
        "30 minutes" => "*/30 * * * *",
        "1 hour" => "0 * * * *",
        "6 hours" => "0 */6 * * *",
        "12 hours" => "0 */12 * * *",
        "Daily" => "0 0 * * *",
        "Custom schedule" => strv(rule, "cron"),
        _ => return Err("Choose a valid check frequency".into()),
    };
    if expression.split_whitespace().count() != 5 {
        return Err("Use a five-field cron expression".into());
    }
    let cron = croner::Cron::from_str(expression).map_err(|_| "Invalid cron expression")?;
    let date = zone
        .timestamp_millis_opt(after)
        .single()
        .ok_or("Invalid schedule time")?;
    cron.find_next_occurrence(&date, false)
        .map(|d| d.timestamp_millis())
        .map_err(|_| "This schedule has no future occurrence".into())
}
pub(crate) fn window_open(window: &str, zone: &str, at: i64) -> Result<bool, String> {
    let zone = chrono_tz::Tz::from_str(zone).map_err(|_| "Invalid timezone")?;
    let hour = zone
        .timestamp_millis_opt(at)
        .single()
        .ok_or("Invalid time")?
        .hour();
    match window {
        "Any time" | "" => Ok(true),
        "Overnight · 00:00–07:00" => Ok(hour < 7),
        "Evening · 18:00–23:00" => Ok((18..23).contains(&hour)),
        _ => Err("Invalid download window".into()),
    }
}
/// Sets what the rule reports and adds it to the rule's own history.
pub(super) fn note(rule: &mut Value, message: &str) {
    rule["result"] = json!(message);
    let mut history = rule["history"].as_array().cloned().unwrap_or_default();
    // The history records what changed, not every check that found the same thing again.
    if history
        .first()
        .and_then(Value::as_str)
        .and_then(|line| line.split_once(" UTC · "))
        .is_some_and(|(_, last)| last == message)
    {
        return;
    }
    history.insert(
        0,
        json!(format!(
            "{} · {message}",
            chrono::Utc::now().format("%Y-%m-%d %H:%M UTC")
        )),
    );
    history.truncate(100);
    rule["history"] = json!(history);
}

const DAY: i64 = 86_400_000;
/// A release that failed for a monitor is left alone this long.
const AVOID_FOR: i64 = 14 * DAY;
/// After this many failed releases for one film or episode, a monitor waits for the user.
const ATTEMPTS: usize = 3;
/// Searches in a row a source may leave unanswered before a monitor asks the user to look at it.
const STRIKES: u64 = 3;

/// Why a check could not run, and under which heading the monitor then shows.
#[derive(Debug)]
pub(super) struct Problem {
    code: &'static str,
    message: String,
}
impl From<String> for Problem {
    fn from(message: String) -> Self {
        let code = if message == super::sources::NO_SOURCE {
            "needs_source"
        } else if message.starts_with("Connect ") || message.starts_with("Reconnect ") {
            "needs_provider"
        } else {
            "failed"
        };
        Problem { code, message }
    }
}
impl From<&str> for Problem {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

/// What one check found for the title a rule covers.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Check {
    movie: bool,
    found: usize,
    downloading: usize,
    waiting: usize,
    failed: usize,
    watched: usize,
    owned: usize,
    upcoming: usize,
    next: Option<(i64, String)>,
    /// When the newest episode the rule covers aired.
    latest: Option<i64>,
    reason: Option<String>,
    /// What was found replaces a download of this monitor that failed.
    retry: bool,
    /// The id the title is stored under, which a rule made from a list may not have yet.
    media_id: String,
    avoid: Vec<Value>,
    /// What this monitor already downloaded, by season ("0" for a film), so that a file the
    /// user deleted afterwards is not fetched again.
    got: std::collections::BTreeMap<String, Vec<i64>>,
}

/// The episodes a rule covers at `at`: those to get, and what is known about the rest.
#[derive(Debug, Default, PartialEq)]
struct Coverage {
    due: Vec<(i32, i32)>,
    watched: usize,
    upcoming: usize,
    next: Option<(i64, String)>,
    latest: Option<i64>,
}

fn season_scoped(rule: &Value) -> bool {
    match rule["scope"].as_str() {
        Some(scope) => scope == "season",
        // A rule from before scopes existed names one season whenever it is not 0.
        None => rule["season"].as_i64().is_some_and(|season| season != 0),
    }
}

fn coverage(
    rule: &Value,
    episodes: &[Value],
    watched: &dyn Fn(i32, i32) -> bool,
    at: i64,
) -> Coverage {
    let scope = rule["scope"].as_str();
    let season = rule["season"].as_i64().unwrap_or(0);
    let created = rule["createdAt"].as_i64().unwrap_or(at);
    let one_season = season_scoped(rule);
    let listed = rule["episodes"]
        .as_array()
        .filter(|list| !list.is_empty() && scope.is_none_or(|scope| scope == "season"));
    let mut result = Coverage::default();
    for episode in episodes {
        let s = episode["season"].as_i64().unwrap_or(0) as i32;
        let e = episode["episode"].as_i64().unwrap_or(0) as i32;
        if s < 1
            || e < 1
            || (one_season && i64::from(s) != season)
            || listed.is_some_and(|list| !list.contains(&json!(e)))
        {
            continue;
        }
        let Ok(date) = chrono::DateTime::parse_from_rfc3339(strv(episode, "released")) else {
            continue;
        };
        let aired = date.timestamp_millis();
        if aired > at {
            // A rule from before scopes existed looks ahead only when it says so.
            if scope.is_some() || flag(rule, "future") {
                result.upcoming += 1;
                if result.next.as_ref().is_none_or(|next| aired < next.0) {
                    result.next = Some((aired, format!("S{s:02}E{e:02}")));
                }
            }
            continue;
        }
        let covered = match scope {
            Some("new") => aired > created,
            Some(_) => true,
            None => flag(rule, "future") || aired <= created,
        };
        if !covered {
            continue;
        }
        result.latest = result.latest.max(Some(aired));
        if watched(s, e) {
            result.watched += 1;
        } else {
            result.due.push((s, e));
        }
    }
    result
}

/// Two rules that would download the same thing.
fn overlaps(a: &Value, b: &Value, movie: bool) -> bool {
    let listed = |rule: &Value| rule["episodes"].as_array().cloned().unwrap_or_default();
    let (first, second) = (listed(a), listed(b));
    flag(a, "upgrade") == flag(b, "upgrade")
        && (movie
            || !season_scoped(a)
            || !season_scoped(b)
            || (a["season"].as_i64() == b["season"].as_i64()
                && (first.is_empty()
                    || second.is_empty()
                    || first.iter().any(|episode| second.contains(episode)))))
}

fn count(number: usize, word: &str) -> String {
    if number == 1 {
        format!("1 {word}")
    } else {
        format!("{number} {word}s")
    }
}

/// The heading a finished check files the monitor under, the sentence it shows, and whether the
/// monitor has nothing left to do, ever.
fn summary(rule: &Value, check: &Check, at: i64) -> (&'static str, String, bool) {
    let quality = match super::sources::resolution_height(strv(rule, "quality")) {
        0 => String::new(),
        height => format!("{} ", super::upgrades::label(height)),
    };
    let episodes = |number| count(number, "episode");
    if check.found > 0 {
        let sentence = if check.retry {
            "The last download failed · trying another release".into()
        } else if check.movie {
            "Found a release · downloading".into()
        } else {
            format!("Found {} · downloading", episodes(check.found))
        };
        return ("found", sentence, false);
    }
    if check.downloading > 0 {
        let sentence = if check.movie {
            "Downloading".into()
        } else {
            format!("Downloading {}", episodes(check.downloading))
        };
        return ("downloading", sentence, false);
    }
    if check.failed > 0 {
        let sentence = if check.movie {
            "The download failed".into()
        } else {
            format!("{} failed to download", episodes(check.failed))
        };
        return ("failed", sentence, false);
    }
    if check.waiting > 0 {
        let sentence = if check.movie {
            format!("No {quality}release yet")
        } else {
            format!("No {quality}release yet for {}", episodes(check.waiting))
        };
        return ("searching", sentence, false);
    }
    if check.movie {
        return if check.owned > 0 {
            ("done", "In your library · ready to watch".into(), true)
        } else {
            (
                "watched",
                "Already watched · nothing to download".into(),
                true,
            )
        };
    }
    let season = rule["season"].as_i64().filter(|_| season_scoped(rule));
    let settled = check.upcoming == 0
        && check.owned + check.watched > 0
        && match rule["scope"].as_str() {
            // A catalog can list a season's later episodes late, so a season is over two weeks
            // after its last episode aired.
            Some("season") => check.latest.is_some_and(|aired| aired < at - 14 * DAY),
            Some(_) => false,
            None => !flag(rule, "future"),
        };
    match (settled, check.owned > 0, season) {
        (true, true, Some(season)) => ("done", format!("Season {season} is in your library"), true),
        (true, true, None) => ("done", "Every episode is in your library".into(), true),
        (true, false, Some(season)) => (
            "watched",
            format!("You have watched all of season {season}"),
            true,
        ),
        (true, false, None) => ("watched", "You have watched every episode".into(), true),
        (false, ..) if check.next.is_some() => ("uptodate", "Up to date".into(), false),
        (false, ..) => (
            "uptodate",
            "Up to date · no new episode announced".into(),
            false,
        ),
    }
}

/// A download's own error when it is safe and short enough to show, else a plain stand-in.
fn failure(error: Option<&str>) -> String {
    match error.map(str::trim) {
        Some(error)
            if !error.is_empty()
                && error.len() <= 120
                && !error.contains("://")
                && !error.contains(['/', '\\']) =>
        {
            error.into()
        }
        _ => "The download failed".into(),
    }
}
impl Runtime {
    pub(super) fn update_rule_revision(
        &self,
        id: &str,
        revision: &Value,
        value: &Value,
    ) -> Result<(), String> {
        let changed = self.db.lock().map_err(|_| "Database unavailable")?.execute(
            "UPDATE moviebox_documents SET payload=?1 WHERE kind='rule' AND id=?2 AND json_extract(payload,'$.revision')=?3",
            rusqlite::params![serde_json::to_string(value).map_err(|e|e.to_string())?, id, revision.as_i64().unwrap_or(0)],
        ).map_err(|e|e.to_string())?;
        if changed == 0 {
            return Err("Rule changed during this check".into());
        }
        Ok(())
    }

    /// The id a title is stored under. A title picked from a list has a temporary one until
    /// its details are loaded.
    fn canonical_media(&self, id: &str) -> Result<String, String> {
        Ok(self
            .get("tmdb-alias", id)?
            .and_then(|alias| alias["id"].as_str().map(String::from))
            .unwrap_or_else(|| id.into()))
    }

    pub(super) fn save_rule(&self, mut rule: Value) -> Result<Value, String> {
        let id = strv(&rule, "id").to_string();
        if id.is_empty() || strv(&rule, "name").trim().is_empty() {
            return Err("Give the rule a name".into());
        }
        rule["mediaId"] = json!(self.canonical_media(strv(&rule, "mediaId"))?);
        let media = self
            .get("media", strv(&rule, "mediaId"))?
            .ok_or("Select a title from Discover first")?;
        match rule["scope"].as_str() {
            None | Some("new" | "all") => {}
            Some("season") if rule["season"].as_i64().is_some_and(|season| season > 0) => {}
            Some("season") => return Err("Choose which season to download".into()),
            Some(_) => return Err("Choose what this monitor downloads".into()),
        }
        if strv(&rule, "destination").is_empty() {
            return Err("Choose a destination".into());
        }
        self.destination(&media, strv(&rule, "destination"), None, "check.mkv")?;
        window_open(strv(&rule, "window"), strv(&rule, "timezone"), now())?;
        self.subtitle_policy(Some(&rule))?;
        if flag(&rule, "upgrade") && super::sources::resolution_height(strv(&rule, "quality")) == 0
        {
            return Err("Choose 4K, 1080p or 720p as the upgrade target".into());
        }
        if !matches!(rule["upgradePicture"].as_str(), None | Some("hdr" | "dv")) {
            return Err("Choose HDR, Dolby Vision or any picture".into());
        }
        if rule.get("upgrade").is_some() {
            rule["upgradeFound"] = json!(false);
        }
        let old = self.get("rule", &id)?;
        if old.is_none() {
            for other in self.list("rule")? {
                if self.canonical_media(strv(&other, "mediaId"))? == strv(&rule, "mediaId")
                    && overlaps(&rule, &other, strv(&media, "kind") == "movie")
                {
                    return Err(format!(
                        "This title already has a monitor: {}",
                        strv(&other, "name")
                    ));
                }
            }
        }
        // What a pending download was approved for. Renaming a monitor or changing its schedule
        // leaves it alone; changing what the monitor asks for does not.
        let asks = |rule: &Value| {
            json!([
                rule["mediaId"],
                rule["quality"],
                rule["language"],
                rule["scope"],
                rule["future"],
                rule["season"],
                rule["episodes"],
                rule["destination"],
                rule["upgrade"],
                rule["upgradePicture"]
            ])
        };
        let target = old
            .as_ref()
            .map_or(0, |old| old["target"].as_u64().unwrap_or(0));
        rule["target"] =
            json!(target + u64::from(old.as_ref().is_none_or(|old| asks(old) != asks(&rule))));
        // Saving is the user stepping in, so releases that failed before may be tried again.
        rule["avoid"] = json!([]);
        rule["got"] = old.as_ref().map_or(json!({}), |old| old["got"].clone());
        rule["createdAt"] = old
            .as_ref()
            .and_then(|v| v.get("createdAt"))
            .cloned()
            .unwrap_or(json!(now()));
        rule["revision"] = json!(
            old.as_ref()
                .and_then(|v| v["revision"].as_u64())
                .unwrap_or(0)
                + 1
        );
        let paused = strv(&rule, "status") == "paused";
        // A monitor that checks by itself looks right away instead of at its next scheduled time.
        rule["nextCheckAt"] = json!(next_rule_check(&rule, now())?.map(|_| now()));
        rule["history"] = old
            .as_ref()
            .map(|v| v["history"].clone())
            .unwrap_or(json!([]));
        rule["result"] = json!(if paused {
            "Paused"
        } else if strv(&rule, "scheduleMode") == "manual" {
            "Saved · checks when you ask"
        } else {
            "Saved · checking shortly"
        });
        rule["resultCode"] = json!(if paused { "paused" } else { "ready" });
        if let Some(object) = rule.as_object_mut() {
            object.remove("outcome");
        }
        rule["status"] = json!(if paused { "paused" } else { "active" });
        rule["running"] = json!(false);
        self.put("rule", &id, &rule)?;
        self.log("info", "scheduler", "Monitoring rule saved", Some(&id))?;
        Ok(rule)
    }
    pub(super) fn run_rule(
        &self,
        app: AppHandle,
        id: String,
        automatic: bool,
    ) -> Result<(), String> {
        let _guard = self
            .workflow_commit
            .lock()
            .map_err(|_| "Workflow unavailable")?;
        let mut rule = self.get("rule", &id)?.ok_or("Monitoring rule not found")?;
        if automatic && !rule_due(&rule, now()) {
            return Ok(());
        }
        if strv(&rule, "status") == "paused" {
            return Err("This monitor is paused. Resume it to check.".into());
        }
        let before = rule.clone();
        let next = next_rule_check(&rule, now())?;
        {
            let mut running = self
                .running_rules
                .lock()
                .map_err(|_| "Scheduler unavailable")?;
            if !running.insert(id.clone()) {
                return Err("This rule is already checking".into());
            }
        }
        rule["running"] = json!(true);
        rule["result"] = json!("Checking…");
        rule["nextCheckAt"] = json!(next);
        if let Err(error) = self.update_rule_revision(&id, &rule["revision"], &rule) {
            self.running_rules
                .lock()
                .map_err(|_| "Scheduler unavailable")?
                .remove(&id);
            return Err(error);
        }
        let runtime = self.clone();
        let _ = app.emit("movibox://backend-changed", ());
        tauri::async_runtime::spawn(async move {
            let subtitle_result = app
                .state::<AcquisitionState>()
                .list_jobs()
                .and_then(|jobs| runtime.queue_rule_subtitles(&rule, &jobs, false));
            // A subtitle repair that could not be queued is the subtitle screen's to report.
            if let Err(error) = &subtitle_result {
                let _ = runtime.log("warning", "subtitles", error, Some(&id));
            }
            let result = if flag(&rule, "upgrade") {
                runtime
                    .check_upgrades(&app, &rule)
                    .await
                    .map(|report| {
                        let mut outcome = json!({"reason": Value::Null});
                        outcome["upgradeFound"] = json!(report.found());
                        (report.code(), report.message(), report.complete(), outcome)
                    })
                    .map_err(Problem::from)
            } else {
                runtime
                    .check_rule(&app, &rule, automatic)
                    .await
                    .map(|check| {
                        let (code, sentence, complete) = summary(&rule, &check, now());
                        let outcome = json!({
                            "found": check.found, "downloading": check.downloading,
                            "waiting": check.waiting, "failed": check.failed,
                            "watched": check.watched, "owned": check.owned,
                            "nextAirAt": check.next.as_ref().map(|next| next.0),
                            "nextEpisode": check.next.as_ref().map(|next| next.1.clone()),
                            "reason": check.reason, "mediaId": check.media_id, "avoid": check.avoid,
                            "got": check.got,
                        });
                        (code, sentence, complete, outcome)
                    })
            };
            if let Ok(Some(mut latest)) = runtime.get("rule", &id) {
                if latest["revision"] == rule["revision"] {
                    latest["running"] = json!(false);
                    latest["lastCheckedAt"] = json!(now());
                    if let Ok(report) = subtitle_result {
                        latest["subtitleRepair"] = report;
                    }
                    let message = match result {
                        Ok((code, message, complete, mut outcome)) => {
                            latest["status"] = json!(if complete { "complete" } else { "active" });
                            latest["resultCode"] = json!(code);
                            if let Some(details) = outcome.as_object_mut() {
                                if let Some(found) = details.remove("upgradeFound") {
                                    latest["upgradeFound"] = found;
                                }
                                // Kept on the rule itself, not in what the screens read as the outcome.
                                for kept in ["avoid", "got"] {
                                    if let Some(value) = details.remove(kept) {
                                        latest[kept] = value;
                                    }
                                }
                                if let Some(media) = details.remove("mediaId") {
                                    if media.as_str().is_some_and(|media| !media.is_empty()) {
                                        latest["mediaId"] = media;
                                    }
                                }
                            }
                            latest["outcome"] = outcome;
                            message
                        }
                        Err(problem) => {
                            latest["status"] = json!("error");
                            latest["resultCode"] = json!(problem.code);
                            latest["outcome"] = json!({"reason": problem.message});
                            problem.message
                        }
                    };
                    note(&mut latest, &message);
                    if runtime
                        .update_rule_revision(&id, &rule["revision"], &latest)
                        .is_ok()
                    {
                        super::notifications::rule_checked(&app, &runtime, &before, &latest);
                    }
                    let _ = runtime.log(
                        if strv(&latest, "status") == "error" {
                            "error"
                        } else {
                            "info"
                        },
                        "scheduler",
                        &message,
                        Some(&id),
                    );
                }
            }
            if let Ok(mut running) = runtime.running_rules.lock() {
                running.remove(&id);
            }
            let _ = app.emit("movibox://backend-changed", ());
        });
        Ok(())
    }
    /// True when the rule was edited, paused or removed since this check began.
    fn rule_moved_on(&self, rule: &Value) -> Result<bool, String> {
        Ok(self.get("rule", strv(rule, "id"))?.is_none_or(|latest| {
            latest["revision"] != rule["revision"] || strv(&latest, "status") == "paused"
        }))
    }

    /// Releases cannot be downloaded because no debrid account is connected.
    fn provider_missing(&self, reports: &[&Value]) -> Result<Option<Problem>, String> {
        let binding = self.binding()?;
        let blocked = reports
            .iter()
            .flat_map(|report| report["sources"].as_array().into_iter().flatten())
            .any(|source| flag(source, "blocked"));
        Ok(
            (blocked && !self.provider_connected(&binding)).then(|| Problem {
                code: "needs_provider",
                message: format!(
                    "Connect {} in Settings to keep downloading",
                    binding.label()
                ),
            }),
        )
    }

    /// What to make of a search that found nothing while a source did not answer. A passing
    /// outage is only noted on the check, which runs again anyway; a source that keeps failing
    /// is the user's to look at.
    fn unanswered(&self, reports: &[&Value]) -> Result<Option<Result<String, Problem>>, String> {
        let mut names = Vec::<&str>::new();
        let mut lasting = Vec::<&str>::new();
        for source in reports
            .iter()
            .flat_map(|report| report["providers"].as_array().into_iter().flatten())
            .filter(|source| strv(source, "status") == "failed")
        {
            let name = strv(source, "name");
            if names.contains(&name) {
                continue;
            }
            names.push(name);
            if self
                .get("source-health", strv(source, "id"))?
                .is_some_and(|health| health["failures"].as_u64().unwrap_or(0) >= STRIKES)
            {
                lasting.push(name);
            }
        }
        Ok(if names.is_empty() {
            None
        } else if lasting.is_empty() {
            Some(Ok(format!(
                "{} did not answer, so releases may have been missed. MoviBox tries again at the next check.",
                names.join(" and ")
            )))
        } else {
            Some(Err(Problem {
                code: "needs_source",
                message: format!(
                    "{} has not answered the last searches. Check it in Settings.",
                    lasting.join(" and ")
                ),
            }))
        })
    }

    async fn check_rule(
        &self,
        app: &AppHandle,
        rule: &Value,
        automatic: bool,
    ) -> Result<Check, Problem> {
        let rule_id = strv(rule, "id");
        let listed = strv(rule, "mediaId");
        let cached = self
            .get("media", listed)?
            .ok_or("Title is no longer available")?;
        let kind = strv(&cached, "kind");
        let media = self.detail(listed, kind).await?;
        // Details can reveal the id everything else about the title is stored under.
        let id = strv(&media, "id");
        let ids = [id, listed];
        let acquisition = app.state::<AcquisitionState>();
        let jobs = acquisition.list_jobs()?;
        let library = self.list("library")?;
        let at = now();
        let mut check = Check {
            movie: kind == "movie",
            media_id: id.into(),
            ..Default::default()
        };

        // Releases that already failed for this monitor are not picked again for a while.
        let mut avoid = rule["avoid"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|entry| {
                entry["at"]
                    .as_i64()
                    .is_some_and(|then| then > at - AVOID_FOR)
            })
            .collect::<Vec<_>>();
        for job in jobs
            .iter()
            .filter(|job| job.status == "error" && job.source_context["ruleId"] == rule["id"])
        {
            let key = job
                .info_hash
                .as_deref()
                .filter(|hash| !hash.is_empty())
                .map_or(format!("job:{}", job.id), str::to_lowercase);
            if !avoid.iter().any(|entry| strv(entry, "key") == key) {
                avoid.push(json!({"key":key,"at":job.updated_at,"season":job.season,
                    "episodes":super::bridge::job_episodes(job),"error":failure(job.error.as_deref())}));
            }
        }
        avoid.sort_by_key(|entry| std::cmp::Reverse(entry["at"].as_i64().unwrap_or(0)));
        avoid.truncate(30);
        let attempts = |season: Option<i32>, episode: Option<i32>| {
            avoid
                .iter()
                .filter(|entry| {
                    episode.is_none_or(|episode| {
                        entry["season"].as_i64() == season.map(i64::from)
                            && entry["episodes"]
                                .as_array()
                                .is_some_and(|list| list.contains(&json!(episode)))
                    })
                })
                .collect::<Vec<_>>()
        };
        let hashes = avoid
            .iter()
            .map(|entry| strv(entry, "key").to_string())
            .collect::<Vec<_>>();
        check.avoid = avoid.clone();

        let mut got = serde_json::from_value::<std::collections::BTreeMap<String, Vec<i64>>>(
            rule["got"].clone(),
        )
        .unwrap_or_default();
        for job in jobs
            .iter()
            .filter(|job| job.status == "done" && job.source_context["ruleId"] == rule["id"])
        {
            let season = got.entry(job.season.unwrap_or(0).to_string()).or_default();
            let episodes = super::bridge::job_episodes(job);
            for episode in if episodes.is_empty() {
                vec![0]
            } else {
                episodes
            } {
                if !season.contains(&i64::from(episode)) {
                    season.push(i64::from(episode));
                }
            }
        }
        check.got = got.clone();

        let on_disk = |path: &str| std::path::Path::new(path).is_file();
        let owned = |season: Option<i32>, episode: Option<i32>| {
            got.get(&season.unwrap_or(0).to_string())
                .is_some_and(|list| list.contains(&i64::from(episode.unwrap_or(0))))
                || library.iter().any(|file| {
                    ids.contains(&strv(file, "mediaId"))
                        && on_disk(strv(file, "path"))
                        && episode.is_none_or(|episode| {
                            file["season"].as_i64() == season.map(i64::from)
                                && file["episodes"]
                                    .as_array()
                                    .is_some_and(|list| list.contains(&json!(episode)))
                        })
                })
                || jobs.iter().any(|job| {
                    ids.contains(&job.media_id.as_str())
                        && job.status == "done"
                        && on_disk(&job.path)
                        && episode.is_none_or(|episode| {
                            job.season == season
                                && super::bridge::job_episodes(job).contains(&episode)
                        })
                })
        };

        if check.movie {
            if ids
                .iter()
                .any(|id| self.is_watched(id, None, None).unwrap_or(false))
            {
                check.watched = 1;
                return Ok(check);
            }
            // A rule from before this option was removed may still say to download a second copy.
            if owned(None, None) && rule["skipExisting"] != json!(false) {
                check.owned = 1;
                return Ok(check);
            }
            if jobs.iter().any(|job| {
                ids.contains(&job.media_id.as_str())
                    && !matches!(job.status.as_str(), "error" | "canceled" | "done")
            }) {
                check.downloading = 1;
                return Ok(check);
            }
            let failures = attempts(None, None);
            if automatic && failures.len() >= ATTEMPTS {
                check.failed = 1;
                check.reason = Some(format!(
                    "{} releases failed to download. Check again to try others, or choose a release yourself.",
                    failures.len()
                ));
                return Ok(check);
            }
            let report = self
                .search_sources(
                    id,
                    kind,
                    None,
                    None,
                    strv(rule, "quality"),
                    strv(rule, "language"),
                )
                .await?;
            if strv(&report, "state") == "missing_provider" {
                return Err(super::sources::NO_SOURCE.into());
            }
            let mut source = None;
            for row in report["sources"].as_array().into_iter().flatten() {
                // Nothing picks a cinema recording on the user's behalf.
                if flag(row, "blocked") || flag(row, "cinema") {
                    continue;
                }
                let hash = self
                    .get("source", strv(row, "id"))?
                    .map(|saved| strv(&saved["raw"], "infoHash").to_lowercase())
                    .unwrap_or_default();
                if !hashes.contains(&hash) {
                    source = Some(strv(row, "id"));
                    break;
                }
            }
            let Some(source) = source else {
                if let Some(problem) = self.provider_missing(&[&report])? {
                    return Err(problem);
                }
                let unanswered = match self.unanswered(&[&report])? {
                    Some(Err(problem)) => return Err(problem),
                    Some(Ok(note)) => Some(note),
                    None => None,
                };
                if let Some(last) = failures.first() {
                    check.failed = 1;
                    check.reason = Some(format!(
                        "{} No other release is available yet.",
                        strv(last, "error").trim_end_matches('.').to_string() + "."
                    ));
                } else {
                    check.waiting = 1;
                    check.reason = unanswered.or_else(|| {
                        super::release::why_nothing(&[&report])
                            .map(|why| format!("Releases were found but left out: {why}"))
                    });
                }
                return Ok(check);
            };
            let _guard = self
                .workflow_commit
                .lock()
                .map_err(|_| "Workflow unavailable")?;
            if self.rule_moved_on(rule)? {
                return Ok(check);
            }
            match self.enqueue_source(
                app,
                &acquisition,
                source,
                strv(rule, "destination"),
                strv(rule, "window"),
                strv(rule, "timezone"),
                Some(self.subtitle_policy(Some(rule))?),
                Some(rule_id),
            ) {
                Ok(_) => {
                    check.found = 1;
                    check.retry = !failures.is_empty();
                }
                Err(error) => {
                    self.log("error", "scheduler", &error, Some(rule_id))?;
                    check.failed = 1;
                    check.reason = Some(failure(Some(&error)));
                }
            }
            return Ok(check);
        }

        let seen = ids
            .iter()
            .filter_map(|id| self.get("watch-state", id).ok().flatten())
            .flat_map(|state| state["episodes"].as_array().cloned().unwrap_or_default())
            .filter_map(|episode| Some((episode["season"].as_i64()?, episode["episode"].as_i64()?)))
            .collect::<std::collections::HashSet<_>>();
        let covered = coverage(
            rule,
            media["episodes"].as_array().map_or(&[][..], Vec::as_slice),
            &|season, episode| seen.contains(&(i64::from(season), i64::from(episode))),
            at,
        );
        check.watched = covered.watched;
        check.upcoming = covered.upcoming;
        check.next = covered.next;
        check.latest = covered.latest;
        let mut seasons = std::collections::BTreeMap::<i32, Vec<i32>>::new();
        for (season, episode) in covered.due {
            if owned(Some(season), Some(episode)) {
                check.owned += 1;
            } else if automatic && attempts(Some(season), Some(episode)).len() >= ATTEMPTS {
                check.failed += 1;
                check.reason = Some(format!(
                    "{ATTEMPTS} releases failed to download. Check again to try others, or choose a release yourself."
                ));
            } else {
                seasons.entry(season).or_default().push(episode);
            }
        }
        let mut reports = Vec::new();
        'seasons: for (season, episodes) in seasons {
            // A review covers at most 100 episodes.
            for episodes in episodes.chunks(100) {
                if self.rule_moved_on(rule)? {
                    break 'seasons;
                }
                let plan = tokio::time::timeout(
                    std::time::Duration::from_secs(180),
                    self.plan_bundle(
                        super::bridge::BundleRequest {
                            id: id.into(),
                            season,
                            episodes: episodes.to_vec(),
                            quality: strv(rule, "quality").into(),
                            language: strv(rule, "language").into(),
                            method: "Season pack".into(),
                            automatic: true,
                            avoid: hashes.clone(),
                        },
                        &acquisition,
                    ),
                )
                .await
                .map_err(|_| {
                    "The search took too long. MoviBox tries again at the next check."
                })??;
                let rows =
                    |status: &str| plan.rows.iter().filter(|row| row.status == status).count();
                if plan
                    .reports
                    .iter()
                    .any(|report| strv(report, "state") == "missing_provider")
                {
                    return Err(super::sources::NO_SOURCE.into());
                }
                check.downloading += rows("existing");
                for row in plan.rows.iter().filter(|row| row.status == "missing") {
                    if attempts(Some(season), Some(row.episode)).is_empty() {
                        check.waiting += 1;
                    } else {
                        check.failed += 1;
                    }
                }
                let found = rows("ready") + rows("pending");
                if found > 0 {
                    check.retry |= plan
                        .rows
                        .iter()
                        .filter(|row| matches!(row.status.as_str(), "ready" | "pending"))
                        .any(|row| !attempts(Some(season), Some(row.episode)).is_empty());
                    if rows("pending") > 0 {
                        // Releases that are not on the debrid account yet are fetched there first;
                        // the download starts by itself when they are ready.
                        if self.rule_moved_on(rule)? {
                            break 'seasons;
                        }
                        self.queue_wait(
                            &plan.id,
                            strv(rule, "destination"),
                            strv(rule, "window"),
                            strv(rule, "timezone"),
                            Some(rule),
                        )?;
                    } else {
                        let _guard = self
                            .workflow_commit
                            .lock()
                            .map_err(|_| "Workflow unavailable")?;
                        if self.rule_moved_on(rule)? {
                            break 'seasons;
                        }
                        self.set_plan_subtitles(&plan.id, Some(rule))?;
                        self.enqueue_bundle(
                            app,
                            &acquisition,
                            &plan.id,
                            strv(rule, "destination"),
                            strv(rule, "window"),
                            strv(rule, "timezone"),
                        )?;
                    }
                    check.found += found;
                }
                self.log(
                    "info",
                    "scheduler",
                    &format!("Season {season} reviewed through bundle {}", plan.id),
                    Some(rule_id),
                )?;
                reports.extend(plan.reports);
            }
        }
        if check.found == 0 && check.waiting + check.failed > 0 {
            let reports = reports.iter().collect::<Vec<_>>();
            if let Some(problem) = self.provider_missing(&reports)? {
                return Err(problem);
            }
            let unanswered = match self.unanswered(&reports)? {
                Some(Err(problem)) => return Err(problem),
                Some(Ok(note)) => Some(note),
                None => None,
            };
            if check.reason.is_none() {
                check.reason = unanswered.or_else(|| {
                    super::release::why_nothing(&reports)
                        .map(|why| format!("Releases were found but left out: {why}"))
                });
            }
        }
        Ok(check)
    }
}
pub(super) fn start(runtime: Runtime, app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // A crash during a check retries once; missed ticks never replay as a burst.
        if let Ok(rules) = runtime.list("rule") {
            for mut rule in rules {
                if flag(&rule, "running") {
                    recover_rule(&mut rule, now());
                    let _ = runtime.put("rule", strv(&rule, "id"), &rule);
                }
            }
        }
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(15));
        let mut previous_tick = 0;
        loop {
            timer.tick().await;
            let time = now();
            // The restart that ends an update would cut a new check short. Checks that fall
            // due meanwhile are late, not missed.
            #[cfg(any(desktop, target_os = "android"))]
            {
                if app
                    .try_state::<std::sync::Arc<super::updates::Updates>>()
                    .is_some_and(|updates| updates.installing())
                {
                    previous_tick = time;
                    continue;
                }
            }
            let catch_up = runtime.prefs().map(|p| flag(&p, "catchUp")).unwrap_or(true);
            if let Ok(rules) = runtime.list("rule") {
                for mut rule in rules {
                    if !rule_due(&rule, time) {
                        continue;
                    }
                    if !catch_up && time - previous_tick > 90_000 {
                        if let Ok(next) = next_rule_check(&rule, time) {
                            rule["nextCheckAt"] = json!(next);
                            let _ = runtime.put("rule", strv(&rule, "id"), &rule);
                        }
                        continue;
                    }
                    if runtime
                        .running_rules
                        .lock()
                        .map(|r| r.len() >= 2)
                        .unwrap_or(true)
                    {
                        break;
                    }
                    let _ = runtime.run_rule(app.clone(), strv(&rule, "id").into(), true);
                }
            }
            previous_tick = time;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manual_rules_never_become_due_even_after_restart_or_a_stale_timestamp() {
        let mut rule = json!({"scheduleMode":"manual","frequency":"Custom schedule","cron":"invalid unused cron","timezone":"UTC","status":"active","running":true,"nextCheckAt":1});
        assert_eq!(next_rule_check(&rule, 1000).unwrap(), None);
        recover_rule(&mut rule, 2000);
        assert_eq!(rule["running"], false);
        assert!(rule["nextCheckAt"].is_null());
        rule["nextCheckAt"] = json!(1);
        assert!(!rule_due(&rule, 5000));
        rule["status"] = json!("error");
        assert!(!rule_due(&rule, 5000));
        let legacy =
            json!({"frequency":"Daily","timezone":"UTC","status":"active","nextCheckAt":1});
        assert!(next_rule_check(&legacy, 1000).unwrap().is_some());
        assert!(rule_due(&legacy, 5000));
        rule["scheduleMode"] = json!("invalid");
        assert!(next_rule_check(&rule, 1000).is_err());
    }
    fn at(date: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(&format!("{date}T00:00:00Z"))
            .unwrap()
            .timestamp_millis()
    }
    fn show() -> Vec<Value> {
        [
            (1, 1, "2026-01-01"),
            (1, 2, "2026-01-08"),
            (2, 1, "2026-06-01"),
            (2, 2, "2026-06-08"),
            (2, 3, "2026-06-15"),
            (0, 1, "2026-03-01"),
        ]
        .into_iter()
        .map(|(season, episode, date)| {
            json!({"season":season,"episode":episode,"released":format!("{date}T00:00:00Z")})
        })
        .chain([json!({"season":2,"episode":4,"released":""})])
        .collect()
    }
    #[test]
    fn a_rule_covers_the_episodes_its_scope_says() {
        let today = at("2026-06-10");
        let none = |_, _| false;
        let rule = |scope: &str, season: i64| json!({"scope":scope,"season":season,"createdAt":at("2026-06-05")});
        // Only what airs after the monitor was created.
        let new = coverage(&rule("new", 0), &show(), &none, today);
        assert_eq!(new.due, [(2, 2)]);
        assert_eq!(
            (new.upcoming, new.next),
            (1, Some((at("2026-06-15"), "S02E03".into())))
        );
        // Everything not watched yet, never specials or episodes without a date.
        let watched = |season, episode| (season, episode) == (1, 1);
        let all = coverage(&rule("all", 0), &show(), &watched, today);
        assert_eq!(all.due, [(1, 2), (2, 1), (2, 2)]);
        assert_eq!((all.watched, all.upcoming), (1, 1));
        assert_eq!(all.latest, Some(at("2026-06-08")));
        let season = coverage(&rule("season", 1), &show(), &none, today);
        assert_eq!(
            (season.due.as_slice(), season.upcoming),
            ([(1, 1), (1, 2)].as_slice(), 0)
        );
        // A rule saved before scopes existed keeps meaning what it meant.
        let old = json!({"future":false,"season":0,"createdAt":at("2026-06-05")});
        let before = coverage(&old, &show(), &none, today);
        assert_eq!(before.due, [(1, 1), (1, 2), (2, 1)]);
        assert_eq!((before.upcoming, before.next.clone()), (0, None));
        let ahead =
            json!({"future":true,"season":2,"episodes":[2, 3],"createdAt":at("2026-06-05")});
        let ahead = coverage(&ahead, &show(), &none, today);
        assert_eq!(
            (ahead.due.as_slice(), ahead.upcoming),
            ([(2, 2)].as_slice(), 1)
        );
    }
    #[test]
    fn a_check_is_summed_up_in_one_plain_sentence() {
        let today = at("2026-06-30");
        let series = json!({"scope":"all","season":0,"quality":"1080p or better"});
        let line = |rule: &Value, check: Check| summary(rule, &check, today);
        let check = Check::default;
        assert_eq!(
            line(
                &series,
                Check {
                    found: 3,
                    waiting: 2,
                    ..check()
                }
            ),
            ("found", "Found 3 episodes · downloading".into(), false)
        );
        assert_eq!(
            line(
                &series,
                Check {
                    downloading: 1,
                    waiting: 2,
                    ..check()
                }
            ),
            ("downloading", "Downloading 1 episode".into(), false)
        );
        assert_eq!(
            line(
                &series,
                Check {
                    waiting: 2,
                    ..check()
                }
            ),
            (
                "searching",
                "No 1080p release yet for 2 episodes".into(),
                false
            )
        );
        assert_eq!(
            line(
                &series,
                Check {
                    failed: 1,
                    ..check()
                }
            ),
            ("failed", "1 episode failed to download".into(), false)
        );
        // A series that may continue is never finished.
        assert_eq!(
            line(
                &series,
                Check {
                    owned: 8,
                    ..check()
                }
            ),
            (
                "uptodate",
                "Up to date · no new episode announced".into(),
                false
            )
        );
        let next = Some((today + DAY, "S02E05".to_string()));
        assert_eq!(
            line(
                &series,
                Check {
                    owned: 8,
                    upcoming: 1,
                    next,
                    ..check()
                }
            ),
            ("uptodate", "Up to date".into(), false)
        );
        // A season is finished two weeks after its last episode, in case the catalog is late.
        let season = json!({"scope":"season","season":2,"quality":"Any quality"});
        let aired = |days| Some(today - days * DAY);
        assert_eq!(
            line(
                &season,
                Check {
                    owned: 3,
                    latest: aired(3),
                    ..check()
                }
            )
            .0,
            "uptodate"
        );
        assert_eq!(
            line(
                &season,
                Check {
                    owned: 3,
                    latest: aired(20),
                    ..check()
                }
            ),
            ("done", "Season 2 is in your library".into(), true)
        );
        assert_eq!(
            line(
                &season,
                Check {
                    watched: 3,
                    latest: aired(20),
                    ..check()
                }
            ),
            ("watched", "You have watched all of season 2".into(), true)
        );
        let old = json!({"future":false,"season":0,"quality":"Any quality"});
        assert_eq!(
            line(
                &old,
                Check {
                    owned: 2,
                    ..check()
                }
            ),
            ("done", "Every episode is in your library".into(), true)
        );
        let film = |check: Check| {
            line(
                &json!({"quality":"4K or better"}),
                Check {
                    movie: true,
                    ..check
                },
            )
        };
        assert_eq!(
            film(Check {
                waiting: 1,
                ..check()
            })
            .1,
            "No 4K release yet"
        );
        assert_eq!(
            film(Check {
                found: 1,
                retry: true,
                ..check()
            })
            .1,
            "The last download failed · trying another release"
        );
        assert_eq!(
            film(Check {
                found: 1,
                ..check()
            })
            .1,
            "Found a release · downloading"
        );
        assert_eq!(
            film(Check {
                owned: 1,
                ..check()
            }),
            ("done", "In your library · ready to watch".into(), true)
        );
        assert_eq!(
            film(Check {
                watched: 1,
                ..check()
            }),
            (
                "watched",
                "Already watched · nothing to download".into(),
                true
            )
        );
        let any = line(
            &json!({"quality":"Any quality"}),
            Check {
                movie: true,
                waiting: 1,
                ..check()
            },
        );
        assert_eq!(any.1, "No release yet");
    }
    #[test]
    fn two_monitors_for_the_same_thing_overlap() {
        let all = json!({"scope":"all","season":0});
        let new = json!({"scope":"new","season":0});
        let first = json!({"scope":"season","season":1});
        let second = json!({"scope":"season","season":2});
        let old_first = json!({"season":1,"future":false});
        let upgrade = json!({"scope":"all","season":0,"upgrade":true});
        assert!(overlaps(&all, &new, false));
        assert!(overlaps(&all, &first, false));
        assert!(overlaps(&first, &old_first, false));
        assert!(!overlaps(&first, &second, false));
        assert!(!overlaps(&all, &upgrade, false));
        assert!(overlaps(&first, &second, true));
        let some = |episodes: &[i32]| json!({"season":1,"future":false,"episodes":episodes});
        assert!(!overlaps(&some(&[1, 2]), &some(&[3]), false));
        assert!(overlaps(&some(&[1, 2]), &some(&[2]), false));
    }
    #[test]
    fn problems_are_filed_by_what_the_user_has_to_do() {
        assert_eq!(
            Problem::from(crate::moviebox::sources::NO_SOURCE).code,
            "needs_source"
        );
        assert_eq!(
            Problem::from("Reconnect your TorBox account").code,
            "needs_provider"
        );
        assert_eq!(
            Problem::from("Connect TorBox in Settings to keep downloading").code,
            "needs_provider"
        );
        assert_eq!(Problem::from("Title is no longer available").code, "failed");
        assert_eq!(
            failure(Some("TorBox monthly download limit reached")),
            "TorBox monthly download limit reached"
        );
        for hidden in [
            Some("GET https://host/secret failed"),
            Some("/Users/me/file.mkv is locked"),
            Some(""),
            None,
        ] {
            assert_eq!(failure(hidden), "The download failed");
        }
    }
    #[test]
    fn one_missed_search_is_a_note_and_a_source_that_keeps_failing_needs_the_user() {
        let runtime = crate::moviebox::tests::test_runtime(std::path::Path::new(":memory:"));
        let report = json!({"providers":[
            {"id":"a","name":"Fixture","status":"failed"},
            {"id":"b","name":"Other","status":"searched"},
            {"id":"a","name":"Fixture","status":"failed"}]});
        assert!(runtime
            .unanswered(&[&json!({"providers":[{"id":"b","status":"searched"}]})])
            .unwrap()
            .is_none());
        let health = |failures: u64| {
            runtime
                .put("source-health", "a", &json!({"failures":failures}))
                .unwrap();
            runtime.unanswered(&[&report]).unwrap().unwrap()
        };
        assert_eq!(
            health(STRIKES - 1).ok().unwrap(),
            "Fixture did not answer, so releases may have been missed. MoviBox tries again at the next check."
        );
        let problem = health(STRIKES).err().unwrap();
        assert_eq!(
            (problem.code, problem.message.as_str()),
            (
                "needs_source",
                "Fixture has not answered the last searches. Check it in Settings."
            )
        );
    }
    #[test]
    fn history_records_changes_not_every_identical_check() {
        let mut rule = json!({});
        note(&mut rule, "Up to date");
        note(&mut rule, "Up to date");
        note(&mut rule, "Found 1 episode · downloading");
        note(&mut rule, "Up to date");
        assert_eq!(rule["history"].as_array().unwrap().len(), 3);
        assert_eq!(rule["result"], "Up to date");
    }
    #[test]
    fn a_title_gets_one_monitor_and_edits_keep_what_was_approved() {
        let runtime = crate::moviebox::tests::test_runtime(std::path::Path::new(":memory:"));
        let folder = std::env::temp_dir().join(format!("movibox-rule-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let show = json!({"id":"tt1","title":"Show","kind":"series"});
        runtime.put("media", "tt1", &show).unwrap();
        runtime
            .put("tmdb-alias", "tmdb:tv:5", &json!({"id":"tt1"}))
            .unwrap();
        let rule = |id: &str, media: &str, scope: &str, season: i64| {
            json!({"id":id,"name":format!("Show {id}"),"mediaId":media,"scope":scope,"season":season,
            "quality":"1080p or better","language":"Any language","scheduleMode":"scheduled",
            "frequency":"Daily","timezone":"UTC","window":"Any time","destination":folder.to_str().unwrap()})
        };
        // The catalog's own id is stored, whichever id the title was opened with.
        let saved = runtime.save_rule(rule("a", "tmdb:tv:5", "new", 0)).unwrap();
        assert_eq!(saved["mediaId"], "tt1");
        assert_eq!(
            (&saved["resultCode"], &saved["target"]),
            (&json!("ready"), &json!(1))
        );
        assert!(saved["nextCheckAt"].as_i64().unwrap() <= now());
        assert_eq!(
            runtime.save_rule(rule("b", "tt1", "all", 0)).unwrap_err(),
            "This title already has a monitor: Show a"
        );
        assert!(runtime.save_rule(rule("c", "tt1", "season", 0)).is_err());
        // A rename keeps a download that is waiting for approval; a new quality does not.
        let mut edited = rule("a", "tt1", "new", 0);
        edited["name"] = json!("Renamed");
        assert_eq!(runtime.save_rule(edited.clone()).unwrap()["target"], 1);
        edited["quality"] = json!("4K or better");
        assert_eq!(runtime.save_rule(edited.clone()).unwrap()["target"], 2);
        edited["status"] = json!("paused");
        let paused = runtime.save_rule(edited).unwrap();
        assert_eq!(
            (&paused["result"], &paused["resultCode"]),
            (&json!("Paused"), &json!("paused"))
        );
        assert!(!rule_due(&paused, now()));
        std::fs::remove_dir_all(folder).unwrap();
    }
    #[test]
    fn guided_weekly_schedule_keeps_local_time_across_dst() {
        let rule = json!({"frequency":"Custom schedule","cron":"15 9 * * 1","timezone":"America/New_York"});
        let start = chrono::DateTime::parse_from_rfc3339("2026-10-31T16:00:00Z")
            .unwrap()
            .timestamp_millis();
        let expected = chrono::DateTime::parse_from_rfc3339("2026-11-02T14:15:00Z")
            .unwrap()
            .timestamp_millis();
        assert_eq!(next_check(&rule, start).unwrap(), expected);
    }
    #[test]
    fn guided_monthly_schedule_skips_missing_dates_and_advances_years() {
        for (cron, start, expected) in [
            (
                "15 9 31 * *",
                "2026-04-01T00:00:00Z",
                "2026-05-31T09:15:00Z",
            ),
            ("0 8 1 * *", "2026-12-01T08:00:00Z", "2027-01-01T08:00:00Z"),
        ] {
            let rule = json!({"frequency":"Custom schedule","cron":cron,"timezone":"UTC"});
            let start = chrono::DateTime::parse_from_rfc3339(start)
                .unwrap()
                .timestamp_millis();
            let expected = chrono::DateTime::parse_from_rfc3339(expected)
                .unwrap()
                .timestamp_millis();
            assert_eq!(next_check(&rule, start).unwrap(), expected);
        }
    }
    #[test]
    fn cron_validates_timezone_and_advances_over_dst() {
        let mut rule = json!({"frequency":"Custom schedule","cron":"30 2 * * *","timezone":"America/New_York"});
        let start = chrono::DateTime::parse_from_rfc3339("2026-03-08T06:59:00Z")
            .unwrap()
            .timestamp_millis();
        let next = next_check(&rule, start).unwrap();
        assert!(next > start);
        assert!(next < start + 2 * 86_400_000);
        rule["timezone"] = json!("Not/A_Timezone");
        assert!(next_check(&rule, start).is_err());
        rule["timezone"] = json!("UTC");
        rule["cron"] = json!("bad cron");
        assert!(next_check(&rule, start).is_err());
    }
    #[test]
    fn cron_day_of_month_and_weekday_have_unix_or_semantics() {
        let rule = json!({"frequency":"Custom schedule","cron":"0 0 1 * 1","timezone":"UTC"});
        let start = chrono::DateTime::parse_from_rfc3339("2026-08-02T00:00:00Z")
            .unwrap()
            .timestamp_millis();
        assert_eq!(
            next_check(&rule, start).unwrap(),
            chrono::DateTime::parse_from_rfc3339("2026-08-03T00:00:00Z")
                .unwrap()
                .timestamp_millis()
        );
    }
    #[test]
    fn overnight_window_uses_selected_timezone() {
        let at = chrono::DateTime::parse_from_rfc3339("2026-08-29T09:00:00Z")
            .unwrap()
            .timestamp_millis();
        assert!(window_open("Overnight · 00:00–07:00", "America/Anchorage", at).unwrap());
        assert!(!window_open("Overnight · 00:00–07:00", "UTC", at).unwrap());
    }
}
