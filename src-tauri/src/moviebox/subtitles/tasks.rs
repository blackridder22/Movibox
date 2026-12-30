//! The queue that finds missing subtitles after a download, and the ways out of it.
//!
//! A task is `queued`, then `running`. A search that saved nothing leaves it `waiting` (nothing
//! suitable exists yet: looked for again on a slowing schedule), `retrying` (a source was out of
//! reach or over its limit) or `needs_attention` (only the user can fix it). After two weeks of
//! looking it is `not_found` and left alone. `dismissed` hides a task for good, so the next
//! start does not bring it back.
use super::{
    files,
    matching::{self, HearingImpaired},
    search::{embedded_languages, SourceReport, Target},
    SubtitleError, NO_SOURCE,
};
use crate::acquisition::{AcquisitionJob, AcquisitionState};
use crate::moviebox::{flag, now, strv, Runtime};
use serde_json::{json, Value};

const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;
/// How long MoviBox keeps looking for a subtitle nobody has published yet.
const SEARCH_WINDOW: i64 = 14 * DAY;
/// Unfinished tasks nobody touched for this long are put away.
const STALE_AFTER: i64 = 30 * DAY;
/// A machine translation is only saved unattended once people had a day to publish a real one.
const HUMAN_HEAD_START: i64 = DAY;
const BUSY: &str = "Subtitle queue unavailable";

/// What an unattended search ended with when a subtitle is now available.
pub(super) struct Done {
    pub message: String,
    pub choice: Option<Value>,
    pub embedded: bool,
}

fn state_after(reason: &str) -> &'static str {
    match reason {
        "authentication" | "file_missing" => "needs_attention",
        "no_match" | "no_safe_match" | "machine_only" | "not_configured" => "waiting",
        _ => "retrying",
    }
}

/// How long to wait before the next look: hours when nothing exists yet, minutes when a source
/// was only out of reach.
fn pause(state: &str, attempts: u64) -> i64 {
    let step = attempts.saturating_sub(1).min(4) as usize;
    if state == "waiting" {
        [1, 3, 6, 12, 24][step] * HOUR
    } else {
        [5, 15, 60, 180, 360][step] * 60_000
    }
}

fn rejected(task: &Value) -> Vec<String> {
    task["rejected"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|key| key.as_str().map(str::to_owned))
        .collect()
}

fn reject(task: &mut Value, keys: impl IntoIterator<Item = String>) {
    let mut all = rejected(task);
    for key in keys {
        if !key.is_empty() && !all.contains(&key) {
            all.push(key);
        }
    }
    let skip = all.len().saturating_sub(60);
    task["rejected"] = json!(all[skip..]);
}

fn touch(task: &mut Value) {
    task["updatedAt"] = json!(now());
    task["revision"] = json!(uuid::Uuid::new_v4().to_string());
}

fn nothing_found(name: &str, sources: &[SourceReport]) -> SubtitleError {
    if sources.is_empty() {
        return SubtitleError::waiting("not_configured", NO_SOURCE);
    }
    let failed: Vec<&SourceReport> = sources.iter().filter(|s| s.state == "failed").collect();
    // A source that answered with nothing is the real news, even when another one failed.
    if sources.iter().any(|s| matches!(s.state, "ok" | "empty")) {
        let mut message = format!("No {name} subtitle found yet. MoviBox keeps looking.");
        if let Some(source) = failed.first() {
            message.push_str(&format!(" {}.", source.message.trim_end_matches('.')));
        }
        return SubtitleError::waiting("no_match", &message);
    }
    let Some(first) = failed.first() else {
        return SubtitleError::waiting("no_match", &format!("{}.", sources[0].message));
    };
    if failed.iter().all(|s| s.failure == Some("authentication")) {
        return SubtitleError::account(&first.message);
    }
    let limited = failed.iter().all(|s| s.failure != Some("unavailable"));
    SubtitleError::temporary(
        if limited {
            "rate_limited"
        } else {
            "provider_unavailable"
        },
        &format!(
            "{}. MoviBox will try again.",
            first.message.trim_end_matches('.')
        ),
        failed.iter().map(|s| s.retry_at).max().unwrap_or(0),
    )
}

fn fail(task: &mut Value, error: SubtitleError, sources: &str) {
    let attempts = task["attempts"].as_u64().unwrap_or(0) + 1;
    task["attempts"] = json!(attempts);
    reject(task, error.rejected);
    let mut state = state_after(error.reason);
    let mut message = error.message;
    let created = task["createdAt"].as_i64().unwrap_or_else(now);
    if state != "needs_attention" && now() - created > SEARCH_WINDOW {
        state = "not_found";
        message = format!(
            "No {} subtitle was found in two weeks of looking. Search again or import a file.",
            matching::language_name(strv(task, "language"))
        );
    }
    task["state"] = json!(state);
    task["reason"] = json!(error.reason);
    task["message"] = json!(message);
    task["nextCheckAt"] = match state {
        "waiting" | "retrying" => json!(error
            .retry_at
            .min(now() + 2 * DAY)
            .max(now() + pause(state, attempts))),
        _ => Value::Null,
    };
    // Which sources existed when nothing could be asked, to notice the day one is connected.
    task["sources"] = json!(sources);
}

impl Runtime {
    /// One unattended search for one language of one video. `tried` are candidates that were
    /// already replaced or turned out unusable; `since` is when the video finished.
    pub(super) async fn find_subtitle(
        &self,
        target: &Target,
        language: &str,
        policy: &Value,
        tried: &[String],
        since: i64,
    ) -> Result<Done, SubtitleError> {
        let name = matching::language_name(language);
        let present = |message: String, embedded| Done {
            message,
            choice: None,
            embedded,
        };
        if !files::language_sidecars(&target.path, language).is_empty() {
            return Ok(present(
                format!("A {name} subtitle is already saved for this video"),
                false,
            ));
        }
        if embedded_languages(&target.path)
            .await
            .is_some_and(|inside| inside.iter().any(|inside| inside == language))
        {
            return Ok(present(
                format!("The video already has a {name} subtitle track"),
                true,
            ));
        }
        let collected = self
            .collect_subtitles(
                target,
                &[language.to_owned()],
                policy["addons"].as_bool().unwrap_or(true),
            )
            .await
            .map_err(|message| SubtitleError::temporary("failed", &message, 0))?;
        let mut ranked = collected.candidates;
        matching::rank(
            &mut ranked,
            HearingImpaired::from_setting(strv(policy, "hearingImpaired")),
            tried,
        );
        let automatic = matching::automatic(
            &ranked,
            &target.video,
            flag(policy, "exactOnly"),
            now() - since > HUMAN_HEAD_START,
            tried,
        );
        let (mut unusable, mut limit, mut failure) = (Vec::new(), None, None);
        let mut downloads = 0;
        for candidate in &automatic.picks {
            // A used-up daily allowance stops OpenSubtitles downloads only: add-ons still go on.
            if limit.is_some() && !candidate.addon() {
                continue;
            }
            // Bounded, so a source full of broken files cannot start an endless chain of downloads.
            if downloads == 3 {
                break;
            }
            downloads += 1;
            match self
                .save_candidate(target, candidate, language, false)
                .await
            {
                Ok(saved) if saved.kept => {
                    return Ok(present(
                        format!("A {name} subtitle is already saved for this video"),
                        false,
                    ))
                }
                Ok(saved) => {
                    let file = saved.path.file_name().map(|n| n.to_string_lossy());
                    return Ok(Done {
                        message: format!(
                            "{name} subtitle saved · {} · from {}",
                            candidate.level.evidence(target.video.series),
                            candidate.origin_name
                        ),
                        choice: Some(json!({
                            "candidate": candidate.key,
                            "origin": candidate.origin_name,
                            "release": candidate.release,
                            "match": candidate.level.code(),
                            "manual": false,
                            "file": file,
                        })),
                        embedded: false,
                    });
                }
                Err(error) => match error.reason {
                    "quota" => limit = Some(error),
                    "unusable" => unusable.push(candidate.key.clone()),
                    _ => failure = Some(error),
                },
            }
        }
        let mut error = if let Some(error) = limit.or(failure) {
            error
        } else if !unusable.is_empty() {
            SubtitleError::waiting(
                "no_match",
                &format!(
                    "The {name} subtitles found so far could not be used. MoviBox keeps looking."
                ),
            )
        } else if automatic.weak > 0 {
            let found = match automatic.weak {
                1 => format!("1 {name} subtitle was found"),
                count => format!("{count} {name} subtitles were found"),
            };
            SubtitleError::waiting(
                "no_safe_match",
                &if target.video.multi_episode() {
                    format!("{found}, but this file holds several episodes and only a subtitle made for this exact file is saved automatically. Choose one in Find subtitles.")
                } else {
                    format!("{found}, but none is confirmed for this exact file. Choose one in Find subtitles, or turn off exact matching in Settings.")
                },
            )
        } else if automatic.machine > 0 {
            SubtitleError::waiting(
                "machine_only",
                &format!("Only machine-translated {name} subtitles exist so far. MoviBox keeps looking for one made by a person; you can also choose one in Find subtitles."),
            )
        } else {
            nothing_found(name, &collected.sources)
        };
        error.rejected = unusable;
        Err(error)
    }

    /// The unattended search without a task around it.
    #[cfg(test)]
    pub(super) async fn acquire_subtitle(
        &self,
        job: &AcquisitionJob,
        language: &str,
        policy: &Value,
    ) -> Result<String, SubtitleError> {
        let target = Target::new(job.clone(), &job.path);
        self.find_subtitle(
            &target,
            language,
            policy,
            &[],
            job.completed_at.unwrap_or(0),
        )
        .await
        .map(|done| done.message)
    }

    pub(in crate::moviebox) fn schedule_subtitles(
        &self,
        job: &AcquisitionJob,
    ) -> Result<(), String> {
        if job.status != "done" {
            return Ok(());
        }
        let policy = if let Some(policy) = job.source_context.get("subtitlePolicy") {
            policy.clone()
        } else {
            let preferences = self.prefs()?;
            if job.completed_at.unwrap_or(0)
                < preferences["subtitlesEnabledAt"]
                    .as_i64()
                    .unwrap_or(i64::MAX)
            {
                return Ok(());
            }
            self.subtitle_policy(None)?
        };
        if !flag(&policy, "enabled") {
            return Ok(());
        }
        for language in policy["languages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            self.queue_subtitle_task(job, language, &policy, false, false)?;
        }
        Ok(())
    }

    pub(super) fn claim_subtitle_task(&self) -> Result<Option<Value>, String> {
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        let mut sources = None;
        let mut due: Option<Value> = None;
        for task in self.list("subtitle-job")? {
            if !matches!(strv(&task, "state"), "queued" | "retrying" | "waiting") {
                continue;
            }
            let mut ready = task["nextCheckAt"].as_i64().unwrap_or(0) <= now();
            if !ready && strv(&task, "reason") == "not_configured" {
                if sources.is_none() {
                    sources = Some(self.subtitle_sources()?);
                }
                let current = sources.as_deref().unwrap_or("");
                // A source connected since the last look is the next step this task waited for.
                ready = !current.is_empty() && strv(&task, "sources") != current;
            }
            let order = |task: &Value| {
                (
                    task["state"] != "queued",
                    task["nextCheckAt"].as_i64().unwrap_or(0),
                )
            };
            if ready && due.as_ref().is_none_or(|best| order(&task) < order(best)) {
                due = Some(task);
            }
        }
        let Some(mut task) = due else {
            return Ok(None);
        };
        task["state"] = json!("running");
        task["message"] = json!("Looking for subtitles");
        task["claimedAt"] = json!(now());
        self.put("subtitle-job", strv(&task, "id"), &task)?;
        Ok(Some(task))
    }

    /// `Ok(None)`: the download this task belongs to is gone.
    async fn work_subtitle_task(
        &self,
        acquisition: &AcquisitionState,
        task: &Value,
    ) -> Result<Option<Result<Done, SubtitleError>>, String> {
        let Some(job) = acquisition
            .load_job(strv(task, "jobId"))?
            .filter(|job| job.status == "done")
        else {
            return Ok(None);
        };
        let since = job.completed_at.unwrap_or(0);
        let target = self.subtitle_target(acquisition, &job.id)?;
        if !target.path.is_file() {
            return Ok(Some(Err(SubtitleError {
                reason: "file_missing",
                message: "The video file is missing. Locate it in Library, then search again."
                    .into(),
                retry_at: 0,
                rejected: Vec::new(),
            })));
        }
        let policy = match task.get("policy").filter(|policy| policy.is_object()) {
            Some(policy) => policy.clone(),
            None => self.subtitle_policy(None)?,
        };
        Ok(Some(
            self.find_subtitle(
                &target,
                strv(task, "language"),
                &policy,
                &rejected(task),
                since,
            )
            .await,
        ))
    }

    pub(super) fn settle_subtitle_task(
        &self,
        mut task: Value,
        outcome: Result<Option<Result<Done, SubtitleError>>, String>,
    ) -> Result<(), String> {
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        let id = strv(&task, "id").to_owned();
        // The user retried, replaced or dismissed it meanwhile: their action stands.
        if self.get("subtitle-job", &id)?.is_none_or(|latest| {
            latest["revision"] != task["revision"] || latest["state"] != "running"
        }) {
            return Ok(());
        }
        let before = strv(&task, "reason").to_owned();
        match outcome {
            Ok(None) => return self.remove("subtitle-job", &id),
            Ok(Some(Ok(done))) => {
                task["state"] = json!("done");
                task["reason"] = Value::Null;
                task["message"] = json!(done.message);
                task["nextCheckAt"] = Value::Null;
                task["embedded"] = json!(done.embedded);
                if let Some(choice) = done.choice {
                    task["choice"] = choice;
                }
            }
            Ok(Some(Err(error))) => fail(&mut task, error, &self.subtitle_sources()?),
            // Whatever went wrong inside MoviBox, the task must not stay "running" for ever.
            Err(_) => fail(
                &mut task,
                SubtitleError::temporary(
                    "failed",
                    "MoviBox could not finish this search. It will try again.",
                    0,
                ),
                "",
            ),
        }
        task["updatedAt"] = json!(now());
        self.put("subtitle-job", &id, &task)?;
        // Always "info": a subtitle that is not there yet is not a problem with the download.
        // Repeated looks that end the same way are not written again.
        if task["state"] == "done" || strv(&task, "reason") != before {
            self.log(
                "info",
                "subtitles",
                strv(&task, "message"),
                Some(strv(&task, "jobId")),
            )?;
        }
        Ok(())
    }

    /// Runs the next due task, if any. `changed` is called once the task shows as running.
    pub(super) async fn run_subtitle_task(
        &self,
        acquisition: &AcquisitionState,
        changed: impl Fn(),
    ) -> Result<bool, String> {
        let Some(task) = self.claim_subtitle_task()? else {
            return Ok(false);
        };
        changed();
        let outcome = self.work_subtitle_task(acquisition, &task).await;
        self.settle_subtitle_task(task, outcome)?;
        Ok(true)
    }

    /// Housekeeping, at start and then hourly: interrupted tasks resume, tasks left "needing
    /// attention" by earlier versions for reasons nobody can act on get one fresh look, and tasks
    /// that no longer serve anything are put away.
    pub(super) fn tidy_subtitle_tasks(
        &self,
        acquisition: &AcquisitionState,
        startup: bool,
    ) -> Result<(), String> {
        let jobs: std::collections::HashSet<String> = acquisition
            .list_jobs()?
            .into_iter()
            .map(|job| job.id)
            .collect();
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        let mut revived = 0;
        for mut task in self.list("subtitle-job")? {
            let id = strv(&task, "id").to_owned();
            if !jobs.contains(strv(&task, "jobId")) {
                self.remove("subtitle-job", &id)?;
                continue;
            }
            let before = task.clone();
            // Interrupted by a restart, or by an error that kept its result from being written.
            let stuck = now() - task["claimedAt"].as_i64().unwrap_or(0) > HOUR;
            if task["state"] == "running" && (startup || stuck) {
                task["state"] = json!("queued");
                task["message"] = json!("Waiting to look again");
            }
            if task["createdAt"].as_i64().is_none() {
                task["createdAt"] = json!(now());
                task["updatedAt"] = json!(now());
                if task["state"] == "needs_attention"
                    && state_after(strv(&task, "reason")) != "needs_attention"
                {
                    task["state"] = json!("waiting");
                    task["attempts"] = json!(0);
                    task["message"] = json!("Waiting to look again");
                    // Spread out, so an old pile does not ask every source at once.
                    task["nextCheckAt"] = json!(now() + revived * 30_000);
                    revived += 1;
                }
            }
            let open = !matches!(strv(&task, "state"), "done" | "dismissed" | "running");
            let idle = now() - task["updatedAt"].as_i64().unwrap_or_else(now);
            let removed = open && self.get("hidden-library", strv(&task, "jobId"))?.is_some();
            if removed || (open && task["state"] != "queued" && idle > STALE_AFTER) {
                task["state"] = json!("dismissed");
                task["message"] = json!(if removed {
                    "Put away because the video was removed from Library"
                } else {
                    "Put away after a month without change"
                });
                touch(&mut task);
            }
            if task != before {
                self.put("subtitle-job", &id, &task)?;
            }
        }
        if revived > 0 {
            self.subtitle_wake.notify_one();
        }
        Ok(())
    }

    /// Looks again now, with the current matching settings.
    pub(in crate::moviebox) fn retry_subtitles(&self, id: &str) -> Result<(), String> {
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        let mut task = self
            .get("subtitle-job", id)?
            .ok_or("Subtitle task not found")?;
        if matches!(strv(&task, "state"), "queued" | "running") {
            return Ok(());
        }
        if task["state"] == "done" {
            return Err("This subtitle is already available".into());
        }
        let current = self.subtitle_policy(None)?;
        if !task["policy"].is_object() {
            task["policy"] = json!({});
        }
        for setting in ["exactOnly", "addons", "hearingImpaired"] {
            task["policy"][setting] = current[setting].clone();
        }
        task["state"] = json!("queued");
        task["message"] = json!("Waiting to look again");
        task["reason"] = Value::Null;
        task["nextCheckAt"] = json!(now());
        task["attempts"] = json!(0);
        task["createdAt"] = json!(now());
        touch(&mut task);
        self.put("subtitle-job", id, &task)?;
        self.subtitle_wake.notify_one();
        Ok(())
    }

    /// Tasks stopped for one of these reasons get another look now, because what stopped them
    /// has just changed.
    pub(super) fn revive_subtitle_tasks(&self, reasons: &[&str]) -> Result<(), String> {
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        for mut task in self.list("subtitle-job")? {
            if matches!(
                strv(&task, "state"),
                "waiting" | "retrying" | "needs_attention"
            ) && reasons.contains(&strv(&task, "reason"))
            {
                task["state"] = json!("queued");
                task["message"] = json!("Waiting to look again");
                task["nextCheckAt"] = json!(now());
                touch(&mut task);
                self.put("subtitle-job", strv(&task, "id"), &task)?;
            }
        }
        self.subtitle_wake.notify_one();
        Ok(())
    }

    /// Hides tasks for good. A dismissed task stays on record, so nothing recreates it.
    pub(in crate::moviebox) fn dismiss_subtitles(&self, input: &Value) -> Result<Value, String> {
        let mut ids: Vec<&str> = input["ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        ids.extend(Some(strv(input, "id")).filter(|id| !id.is_empty()));
        if ids.is_empty() || ids.len() > 5000 {
            return Err("Choose the subtitle tasks to dismiss".into());
        }
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        let mut dismissed = 0;
        for id in ids {
            let Some(mut task) = self.get("subtitle-job", id)? else {
                continue;
            };
            if matches!(strv(&task, "state"), "done" | "dismissed") {
                continue;
            }
            task["state"] = json!("dismissed");
            task["message"] = json!("Dismissed by you");
            task["nextCheckAt"] = Value::Null;
            touch(&mut task);
            self.put("subtitle-job", id, &task)?;
            dismissed += 1;
        }
        Ok(json!({ "dismissed": dismissed }))
    }

    fn open_subtitle_task(&self, target: &Target, language: &str) -> Result<Value, String> {
        let id = format!("{}:{language}", target.job.id);
        Ok(self.get("subtitle-job", &id)?.unwrap_or_else(|| {
            json!({"id":id,"jobId":target.job.id,"language":language,"attempts":0,"createdAt":now(),
                "videoPath":target.path,"library":true})
        }))
    }

    /// The user saved a subtitle themselves: the task is finished, and what it replaces is
    /// remembered so it is not offered first again.
    pub(super) fn record_subtitle(
        &self,
        target: &Target,
        language: &str,
        message: &str,
        choice: Value,
    ) -> Result<(), String> {
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        let mut task = self.open_subtitle_task(target, language)?;
        let replaced = strv(&task["choice"], "candidate").to_owned();
        if replaced != strv(&choice, "candidate") {
            reject(&mut task, [replaced]);
        }
        task["choice"] = choice;
        task["state"] = json!("done");
        task["reason"] = Value::Null;
        task["message"] = json!(message);
        task["nextCheckAt"] = Value::Null;
        task["embedded"] = json!(false);
        touch(&mut task);
        self.put("subtitle-job", strv(&task, "id"), &task)?;
        self.log("info", "subtitles", message, Some(&target.job.id))
    }

    /// The user removed the saved subtitle: nothing looks for another until they ask.
    pub(super) fn forget_subtitle(
        &self,
        target: &Target,
        language: &str,
        message: &str,
    ) -> Result<(), String> {
        let _guard = self.subtitle_commit.lock().map_err(|_| BUSY)?;
        let mut task = self.open_subtitle_task(target, language)?;
        let removed = strv(&task["choice"], "candidate").to_owned();
        reject(&mut task, [removed]);
        task["choice"] = Value::Null;
        task["state"] = json!("dismissed");
        task["reason"] = Value::Null;
        task["message"] = json!(message);
        task["nextCheckAt"] = Value::Null;
        touch(&mut task);
        self.put("subtitle-job", strv(&task, "id"), &task)?;
        self.log("info", "subtitles", message, Some(&target.job.id))
    }

    /// Subtitle tasks as the interface shows them: dismissed ones stay out of sight.
    pub(in crate::moviebox) fn subtitle_tasks(&self) -> Result<Vec<Value>, String> {
        let mut tasks = self.list("subtitle-job")?;
        tasks.retain(|task| task["state"] != "dismissed");
        Ok(tasks)
    }
}
