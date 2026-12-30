//! What MoviBox tells the user: system notifications and the in-app list of them.
//!
//! Every event goes into the in-app list at once. Its system notification waits a short while, so
//! events about the same title leave as one, and waits out quiet hours.
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::{now, strv, Runtime};
use crate::acquisition::{AcquisitionJob, AcquisitionState};

mod switches;
mod system;
mod wording;

pub(super) use switches::fill_defaults;
use switches::Switches;
pub(crate) use system::Sink;
use system::System;
pub(super) use system::{open_settings, status};
use wording::{compose, download_part, monitor_part, summary, Note, Part};

/// Events about one title inside this window leave as a single system notification.
const SETTLE_MS: i64 = 30_000;
const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// The in-app list keeps this many, newest last.
const KEEP: usize = 100;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    id: String,
    subject: String,
    name: String,
    send_at: i64,
    parts: Vec<Part>,
}

/// System notifications that have not left yet. It survives a restart.
#[derive(Default, Serialize, Deserialize)]
struct Queue {
    #[serde(default)]
    pending: Vec<Pending>,
    #[serde(default)]
    held: Vec<Note>,
}

impl Queue {
    fn load(runtime: &Runtime) -> Result<Self, String> {
        Ok(runtime
            .get("notification-queue", "system")?
            .and_then(|saved| serde_json::from_value(saved).ok())
            .unwrap_or_default())
    }
    fn save(&self, runtime: &Runtime) -> Result<(), String> {
        let value = serde_json::to_value(self).map_err(|error| error.to_string())?;
        runtime.put("notification-queue", "system", &value)
    }
}

#[derive(Clone)]
pub(crate) struct Center {
    sink: Arc<dyn Sink>,
    /// One decision at a time, so two downloads ending together cannot both start a notification.
    gate: Arc<Mutex<()>>,
    /// The in-app list as last read, so a snapshot does not query for it.
    cache: Arc<Mutex<Option<Vec<Value>>>>,
    /// When the next waiting notification is due; 0 for none.
    due: Arc<AtomicI64>,
    /// The due time the running timer serves.
    timer: Arc<AtomicI64>,
    /// Timers and sending threads. Tests turn them off and drive the clock themselves.
    background: bool,
    #[cfg(test)]
    sent: Arc<tests::Recorder>,
}

impl Center {
    pub(super) fn system(identifier: String) -> Self {
        Self {
            sink: Arc::new(System { identifier }),
            gate: Arc::default(),
            cache: Arc::default(),
            due: Arc::default(),
            timer: Arc::default(),
            background: true,
            #[cfg(test)]
            sent: Arc::default(),
        }
    }

    fn forget_list(&self) {
        if let Ok(mut cache) = self.cache.lock() {
            *cache = None;
        }
    }

    fn put_item(&self, runtime: &Runtime, id: &str, now: i64, text: &Part) -> Result<(), String> {
        self.forget_list();
        runtime.put(
            "notification",
            id,
            &json!({"id":id,"at":now,"kind":text.kind,"title":text.title,"body":text.body,"target":text.target,"read":false}),
        )
    }

    /// Adds an event to the in-app list and queues its system notification.
    fn record(
        &self,
        runtime: &Runtime,
        now: i64,
        subject: &str,
        name: &str,
        part: Part,
    ) -> Result<(), String> {
        {
            let _gate = self.gate.lock().map_err(|_| "Notifications unavailable")?;
            let mut queue = Queue::load(runtime)?;
            let open = queue
                .pending
                .iter_mut()
                .find(|entry| entry.subject == subject && now < entry.send_at);
            if let Some(entry) = open {
                entry.parts.push(part);
                if let Some(text) = compose(&entry.name, &entry.parts) {
                    self.put_item(runtime, &entry.id, now, &text)?;
                }
            } else {
                let id = format!("{now}-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
                self.put_item(runtime, &id, now, &part)?;
                let listed = runtime.list("notification")?;
                for old in listed.iter().take(listed.len().saturating_sub(KEEP)) {
                    runtime.remove("notification", strv(old, "id"))?;
                }
                queue.pending.push(Pending {
                    id,
                    subject: subject.into(),
                    name: name.into(),
                    send_at: now + SETTLE_MS,
                    parts: vec![part],
                });
            }
            queue.save(runtime)?;
            self.forget_list();
            let due = queue.pending.iter().map(|entry| entry.send_at).min();
            self.due.store(due.unwrap_or(0), Ordering::Relaxed);
        }
        self.schedule(runtime, now);
        Ok(())
    }

    /// Sends what is due. Safe to call at any time and more than once.
    fn settle(&self, runtime: &Runtime, now: i64) -> Result<(), String> {
        let switches = Switches::read(&runtime.prefs()?);
        let quiet_until = switches.quiet_until(now);
        let mut leaving = Vec::new();
        {
            let _gate = self.gate.lock().map_err(|_| "Notifications unavailable")?;
            let mut queue = Queue::load(runtime)?;
            let (due, waiting): (Vec<Pending>, Vec<Pending>) = queue
                .pending
                .drain(..)
                .partition(|entry| entry.send_at <= now);
            let changed = !due.is_empty() || (quiet_until.is_none() && !queue.held.is_empty());
            queue.pending = waiting;
            if quiet_until.is_none() {
                // Quiet hours are over: what they held back leaves first, as one.
                leaving
                    .extend(summary(std::mem::take(&mut queue.held)).filter(|_| switches.enabled));
            }
            for entry in due {
                let allowed: Vec<Part> = entry
                    .parts
                    .into_iter()
                    .filter(|part| switches.allows(&part.kind))
                    .collect();
                let Some(text) = compose(&entry.name, &allowed) else {
                    continue;
                };
                let note = Note {
                    kind: text.kind,
                    title: text.title,
                    body: if switches.titles {
                        text.body
                    } else {
                        text.private
                    },
                };
                if quiet_until.is_some() {
                    queue.held.push(note);
                } else {
                    leaving.push(note);
                }
            }
            if changed {
                queue.save(runtime)?;
            }
            let due = queue
                .pending
                .iter()
                .map(|entry| entry.send_at)
                .chain(quiet_until.filter(|_| !queue.held.is_empty()))
                .min();
            self.due.store(due.unwrap_or(0), Ordering::Relaxed);
        }
        self.schedule(runtime, now);
        if leaving.is_empty() {
            return Ok(());
        }
        let (sink, sound, log) = (self.sink.clone(), switches.sound, runtime.clone());
        let send = move || {
            for note in leaving {
                if sink.send(&note.title, &note.body, sound).is_err() {
                    let _ = log.log(
                        "warning",
                        "notifications",
                        "The system refused a notification",
                        None,
                    );
                }
            }
        };
        if self.background {
            // The system can take a moment to answer.
            tauri::async_runtime::spawn_blocking(send);
        } else {
            send();
        }
        Ok(())
    }

    /// One sleep until the next due time. A timer that is no longer needed wakes to nothing.
    fn schedule(&self, runtime: &Runtime, now: i64) {
        let due = self.due.load(Ordering::Relaxed);
        if !self.background || due == 0 || self.timer.swap(due, Ordering::Relaxed) == due {
            return;
        }
        let runtime = runtime.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis((due - now).max(0) as u64)).await;
            runtime.notifications.wake(&runtime);
        });
    }

    fn wake(&self, runtime: &Runtime) {
        if self.settle(runtime, now()).is_err() {
            let _ = runtime.log(
                "warning",
                "notifications",
                "Waiting notifications could not be sent",
                None,
            );
        }
    }

    /// True the first time a download is seen ending in `status`; `None` forgets it once it runs
    /// again. The status a download had before is only known while the app runs, so this is what
    /// keeps a restart from reporting the same ending twice.
    fn first_report(
        &self,
        runtime: &Runtime,
        id: &str,
        status: Option<&str>,
    ) -> Result<bool, String> {
        let _gate = self.gate.lock().map_err(|_| "Notifications unavailable")?;
        let mut reported = runtime
            .get("notification-queue", "reported")?
            .filter(|saved| saved["jobs"].is_object())
            .unwrap_or_else(|| json!({"jobs":{}}));
        let Some(jobs) = reported["jobs"].as_object_mut() else {
            return Ok(false);
        };
        let news = match status {
            Some(status) => jobs.insert(id.into(), json!(status)) != Some(json!(status)),
            None => jobs.remove(id).is_some(),
        };
        if news {
            runtime.put("notification-queue", "reported", &reported)?;
        }
        Ok(news)
    }

    /// Keeps the reported endings of the downloads that still exist. Before the first run there
    /// are none, and every download that has already ended counts as reported.
    fn keep_reports(&self, runtime: &Runtime, jobs: &[AcquisitionJob]) -> Result<(), String> {
        let _gate = self.gate.lock().map_err(|_| "Notifications unavailable")?;
        let saved = runtime.get("notification-queue", "reported")?;
        let kept: serde_json::Map<String, Value> = jobs
            .iter()
            .filter(|job| matches!(job.status.as_str(), "done" | "error"))
            .filter(|job| {
                saved
                    .as_ref()
                    .is_none_or(|saved| saved["jobs"][&job.id] == job.status.as_str())
            })
            .map(|job| (job.id.clone(), json!(job.status)))
            .collect();
        let kept = json!({"jobs":kept});
        if saved.as_ref() != Some(&kept) {
            runtime.put("notification-queue", "reported", &kept)?;
        }
        Ok(())
    }

    /// A download changed status. `jobs` are the downloads to look for its batch in.
    fn download_checked(
        &self,
        runtime: &Runtime,
        job: &AcquisitionJob,
        jobs: &[AcquisitionJob],
        previous: &str,
        now: i64,
    ) -> Result<(), String> {
        if previous == job.status {
            return Ok(());
        }
        if !matches!(job.status.as_str(), "done" | "error") {
            // Running again: if it ends once more, that is news.
            if matches!(previous, "" | "done" | "error") {
                self.first_report(runtime, &job.id, None)?;
            }
            return Ok(());
        }
        if !self.first_report(runtime, &job.id, Some(&job.status))? {
            return Ok(());
        }
        let name = title_of(runtime, job);
        match download_part(job, jobs, &name) {
            Some(part) => self.record(runtime, now, &job.media_id, &name, part),
            None => Ok(()),
        }
    }

    /// Tracks how long a monitor has found nothing. True once a week while it keeps searching.
    fn searching_for_a_week(
        &self,
        runtime: &Runtime,
        id: &str,
        code: &str,
        now: i64,
    ) -> Result<bool, String> {
        let saved = runtime.get("notification-monitor", id)?;
        if code != "searching" {
            if saved.is_some() {
                runtime.remove("notification-monitor", id)?;
            }
            return Ok(false);
        }
        let fresh = saved.is_none();
        let mut state = saved.unwrap_or_else(|| json!({"id":id,"since":now}));
        let since = state["since"].as_i64().unwrap_or(now);
        let told = state["toldAt"].as_i64().unwrap_or(i64::MIN / 2);
        let week = now - since >= WEEK_MS && now - told >= WEEK_MS;
        if week {
            state["toldAt"] = json!(now);
        }
        if week || fresh {
            runtime.put("notification-monitor", id, &state)?;
        }
        Ok(week)
    }

    fn monitor_checked(
        &self,
        runtime: &Runtime,
        before: &Value,
        after: &Value,
        now: i64,
    ) -> Result<bool, String> {
        let id = strv(after, "id");
        if id.is_empty() {
            return Ok(false);
        }
        let week = self.searching_for_a_week(runtime, id, strv(after, "resultCode"), now)?;
        let Some(part) = monitor_part(before, after, week) else {
            return Ok(false);
        };
        let subject = match strv(after, "mediaId") {
            "" => id,
            media => media,
        };
        self.record(runtime, now, subject, strv(after, "name"), part)?;
        Ok(true)
    }
}

fn title_of(runtime: &Runtime, job: &AcquisitionJob) -> String {
    let carried = strv(&job.source_context["media"], "title");
    if !carried.is_empty() {
        return carried.into();
    }
    let saved = runtime.get("media", &job.media_id).ok().flatten();
    match saved.as_ref().map(|media| strv(media, "title")) {
        Some(title) if !title.is_empty() => title.into(),
        // The job is named after its file.
        _ => std::path::Path::new(&job.title)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or(&job.title)
            .into(),
    }
}

fn report(runtime: &Runtime, result: Result<impl Sized, String>) {
    if result.is_err() {
        let _ = runtime.log(
            "warning",
            "notifications",
            "A notification could not be saved",
            None,
        );
    }
}

/// A download changed status. Called from `job_changed` in mod.rs.
pub(crate) fn download_changed(
    app: &AppHandle,
    runtime: &Runtime,
    job: &AcquisitionJob,
    previous: &str,
) {
    if previous == job.status {
        return;
    }
    let ended = matches!(job.status.as_str(), "done" | "error");
    let jobs = if ended && !strv(&job.source_context, "bundleId").is_empty() {
        app.try_state::<AcquisitionState>()
            .and_then(|state| state.list_jobs().ok())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let center = &runtime.notifications;
    report(
        runtime,
        center.download_checked(runtime, job, &jobs, previous, now()),
    );
}

/// A monitor finished a check. `before` is the rule as it was when the check started, `after` as
/// it was saved.
pub(crate) fn rule_checked(app: &AppHandle, runtime: &Runtime, before: &Value, after: &Value) {
    let recorded = runtime
        .notifications
        .monitor_checked(runtime, before, after, now());
    if recorded == Ok(true) {
        let _ = app.emit("movibox://backend-changed", ());
    }
    report(runtime, recorded);
}

/// Sends what a restart interrupted and forgets monitors and downloads that are gone.
pub(super) fn start(app: &AppHandle, runtime: &Runtime) {
    let jobs = app
        .try_state::<AcquisitionState>()
        .and_then(|state| state.list_jobs().ok());
    resume(runtime, jobs.as_deref());
}

fn resume(runtime: &Runtime, jobs: Option<&[AcquisitionJob]>) {
    let center = &runtime.notifications;
    if let Some(jobs) = jobs {
        report(runtime, center.keep_reports(runtime, jobs));
    }
    if let (Ok(states), Ok(rules)) = (runtime.list("notification-monitor"), runtime.list("rule")) {
        for state in states {
            if !rules.iter().any(|rule| rule["id"] == state["id"]) {
                let _ = runtime.remove("notification-monitor", strv(&state, "id"));
            }
        }
    }
    center.wake(runtime);
}

/// The in-app list, oldest first.
pub(super) fn list(runtime: &Runtime) -> Result<Vec<Value>, String> {
    let center = &runtime.notifications;
    // A sleeping timer stops with the computer, so the first snapshot after the due time sends
    // what was waiting.
    let due = center.due.load(Ordering::Relaxed);
    if center.background
        && due > 0
        && now() >= due
        && center
            .due
            .compare_exchange(due, 0, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
    {
        let runtime = runtime.clone();
        tauri::async_runtime::spawn_blocking(move || runtime.notifications.wake(&runtime));
    }
    let mut cache = center
        .cache
        .lock()
        .map_err(|_| "Notifications unavailable")?;
    if cache.is_none() {
        *cache = Some(runtime.list("notification")?);
    }
    Ok(cache.clone().unwrap_or_default())
}

/// Marks the listed notifications read, or all of them when no list is given.
pub(super) fn mark_read(runtime: &Runtime, input: &Value) -> Result<Value, String> {
    let center = &runtime.notifications;
    let _gate = center
        .gate
        .lock()
        .map_err(|_| "Notifications unavailable")?;
    let chosen = input["ids"].as_array();
    for mut item in runtime.list("notification")? {
        if item["read"] == true || chosen.is_some_and(|ids| !ids.contains(&item["id"])) {
            continue;
        }
        item["read"] = json!(true);
        runtime.put("notification", &strv(&item, "id").to_owned(), &item)?;
    }
    center.forget_list();
    Ok(Value::Null)
}

pub(super) fn clear(runtime: &Runtime) -> Result<Value, String> {
    let center = &runtime.notifications;
    let _gate = center
        .gate
        .lock()
        .map_err(|_| "Notifications unavailable")?;
    for item in runtime.list("notification")? {
        runtime.remove("notification", strv(&item, "id"))?;
    }
    center.forget_list();
    Ok(Value::Null)
}

/// Sends one notification now and reports what the system answered.
pub(super) async fn test(runtime: &Runtime) -> Result<Value, String> {
    let sound = Switches::read(&runtime.prefs()?).sound;
    let sink = runtime.notifications.sink.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || {
        sink.send("MoviBox", "This is a test notification.", sound)
    })
    .await
    .map_err(|_| "The test notification was interrupted")?;
    if answer.is_err() {
        runtime.log(
            "warning",
            "notifications",
            "The system refused the test notification",
            None,
        )?;
    }
    let mut result = status();
    result["sent"] = json!(answer.is_ok());
    result["problem"] = json!(answer.err());
    Ok(result)
}

#[cfg(test)]
mod tests;
