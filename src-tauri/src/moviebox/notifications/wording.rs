//! What a notification says. Nothing here sends or stores anything.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::acquisition::AcquisitionJob;
use crate::moviebox::{bridge, sources, strv, upgrades};

/// One thing that happened, worded for the list and for the system.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Part {
    pub(super) kind: String,
    pub(super) title: String,
    pub(super) body: String,
    /// The body without any title name, for when names stay out of system notifications.
    pub(super) private: String,
    /// A later part of the same kind and group replaces the earlier one.
    pub(super) group: String,
    /// Where a click leads: `{"page","id"}`.
    pub(super) target: Value,
}

fn rank(kind: &str) -> u8 {
    match kind {
        "failed" => 5,
        "attention" => 4,
        "upgraded" => 3,
        "ready" => 2,
        "found" => 1,
        _ => 0,
    }
}

fn downloads(count: usize) -> String {
    if count == 1 {
        "1 download".into()
    } else {
        format!("{count} downloads")
    }
}

/// One text for everything that happened to a title inside the settle window.
pub(super) fn compose(name: &str, parts: &[Part]) -> Option<Part> {
    let mut kept: Vec<&Part> = Vec::new();
    for part in parts {
        kept.retain(|old| old.kind != part.kind || old.group != part.group);
        kept.push(part);
    }
    // A finished or failed download says more than "found, downloading" did.
    if kept.iter().any(|part| rank(&part.kind) >= 2) {
        kept.retain(|part| part.kind != "found");
    }
    let lead = *kept.iter().max_by_key(|part| rank(&part.kind))?;
    if kept.len() == 1 {
        return Some(lead.clone());
    }
    let count = |kinds: &[&str]| {
        kept.iter()
            .filter(|part| kinds.contains(&part.kind.as_str()))
            .count()
    };
    let mut phrases = Vec::new();
    match count(&["ready", "upgraded"]) {
        0 => {}
        ready => phrases.push(format!("{} ready", downloads(ready))),
    }
    match count(&["failed"]) {
        0 => {}
        failed => phrases.push(format!("{} failed", downloads(failed))),
    }
    for (kind, phrase) in [
        ("attention", "a monitor needs attention"),
        ("found", "a monitor started a download"),
        ("stale", "a monitor is still searching"),
    ] {
        if count(&[kind]) > 0 {
            phrases.push(phrase.into());
        }
    }
    let summary = phrases.join(", ");
    Some(Part {
        kind: lead.kind.clone(),
        title: lead.title.clone(),
        body: format!("{name}: {summary}."),
        private: sentence(&summary),
        group: String::new(),
        target: lead.target.clone(),
    })
}

/// Starts with a capital and ends with a full stop.
fn sentence(text: &str) -> String {
    let text = text.trim();
    let mut letters = text.chars();
    let Some(first) = letters.next() else {
        return String::new();
    };
    let mut result: String = first.to_uppercase().chain(letters).collect();
    if !result.ends_with(['.', '!', '?']) {
        result.push('.');
    }
    result
}

/// Text that may leave the app: one short line with no address and no path in it.
fn plain(text: &str) -> Option<String> {
    let text = text.lines().next().unwrap_or("").trim();
    let exposes = text.contains("://")
        || text.contains('\\')
        || text
            .split_whitespace()
            .any(|word| word.starts_with('/') || word.starts_with("~/"));
    (!text.is_empty() && !exposes && text.chars().count() <= 160).then(|| sentence(text))
}

/// Why a download failed, as the Downloads screen words it.
fn failure(job: &AcquisitionJob) -> String {
    match job.error.as_deref().map(str::trim) {
        None | Some("") => "Transfer failed.".into(),
        Some(error) => {
            plain(error).unwrap_or_else(|| "Transfer failed. Open Downloads to see why.".into())
        }
    }
}

fn episode_count(jobs: &[&AcquisitionJob]) -> usize {
    jobs.iter()
        .map(|job| bridge::job_episodes(job).len().max(1))
        .sum()
}

/// "Severance S02E05" for one episode, "Severance · Season 2" for more, the title for a movie.
fn label(name: &str, jobs: &[&AcquisitionJob]) -> String {
    let episodes: Vec<(i32, i32)> = jobs
        .iter()
        .filter_map(|job| Some((job.season?, job)))
        .flat_map(|(season, job)| {
            bridge::job_episodes(job)
                .into_iter()
                .map(move |episode| (season, episode))
        })
        .collect();
    match episodes.as_slice() {
        [] => name.into(),
        [(season, episode)] => format!("{name} S{season:02}E{episode:02}"),
        [(season, _), rest @ ..] if rest.iter().all(|(other, _)| other == season) => {
            format!("{name} · Season {season}")
        }
        _ => name.into(),
    }
}

/// What to say when `job` finished or failed. A batch speaks once, when its last file ends.
pub(super) fn download_part(
    job: &AcquisitionJob,
    jobs: &[AcquisitionJob],
    name: &str,
) -> Option<Part> {
    let bundle = strv(&job.source_context, "bundleId");
    let batch: Vec<&AcquisitionJob> = jobs
        .iter()
        .filter(|other| {
            !bundle.is_empty()
                && other.id != job.id
                && strv(&other.source_context, "bundleId") == bundle
                && !matches!(other.status.as_str(), "canceled" | "canceling")
        })
        .chain([job])
        .collect();
    if batch
        .iter()
        .any(|member| !matches!(member.status.as_str(), "done" | "error"))
    {
        return None;
    }
    let (done, failed): (Vec<&AcquisitionJob>, Vec<&AcquisitionJob>) = batch
        .iter()
        .copied()
        .partition(|member| member.status == "done");
    let group = if bundle.is_empty() {
        job.id.as_str()
    } else {
        bundle
    }
    .to_string();
    let label = label(name, &batch);
    if let Some(culprit) = failed
        .iter()
        .find(|member| member.id == job.id)
        .or(failed.first())
    {
        let reason = failure(culprit);
        let (lost, all) = (episode_count(&failed), episode_count(&batch));
        let (body, private) = if batch.len() == 1 {
            (
                format!("{label}: {reason}"),
                "A download failed. Open MoviBox to see why.".into(),
            )
        } else {
            (
                format!("{label}: {lost} of {all} episodes failed. {reason}"),
                format!("{lost} of {all} episodes failed."),
            )
        };
        return Some(Part {
            kind: "failed".into(),
            title: "Download failed".into(),
            body,
            private,
            group,
            target: json!({"page":"downloads","id":culprit.id}),
        });
    }
    let target = json!({"page":"library","id":job.id});
    let replaced = job.source_context["upgrade"]["files"]
        .as_array()
        .is_some_and(|files| !files.is_empty());
    if batch.len() == 1 && replaced {
        let copy = match sources::resolution_height(job.stream_label.as_deref().unwrap_or_default())
        {
            0 => "new copy".to_string(),
            height => format!("{} copy", upgrades::label(height)),
        };
        return Some(Part {
            kind: "upgraded".into(),
            title: "Upgrade ready".into(),
            body: format!("{label}: the {copy} replaced the older one in your library."),
            private: "A better copy replaced the older one in your library.".into(),
            group,
            target,
        });
    }
    let (body, private) = match episode_count(&done) {
        1 => (
            format!("{label} is in your library."),
            "A download is in your library.".into(),
        ),
        count => (
            format!("{label} is in your library · {count} episodes"),
            format!("{count} episodes are in your library."),
        ),
    };
    Some(Part {
        kind: "ready".into(),
        title: "Ready to watch".into(),
        body,
        private,
        group,
        target,
    })
}

/// What a finished check of a monitor is worth saying. `week` is true when the monitor has been
/// searching for seven days and has not been mentioned this week.
pub(super) fn monitor_part(before: &Value, after: &Value, week: bool) -> Option<Part> {
    let (code, was) = (strv(after, "resultCode"), strv(before, "resultCode"));
    let name = strv(after, "name");
    let outcome = &after["outcome"];
    let reason = plain(strv(outcome, "reason"));
    let (kind, title, said, private) = match code {
        // A failed download has already been reported with its reason.
        "failed" if outcome["failed"].as_u64().unwrap_or(0) > 0 => return None,
        "needs_provider" | "needs_source" | "failed" if was != code => (
            "attention",
            "Monitor needs attention",
            plain(strv(after, "result")).or(reason).unwrap_or_else(|| {
                match code {
                    "needs_provider" => {
                        "Connect your debrid account in Settings so MoviBox can keep checking."
                    }
                    "needs_source" => "Add a source in Settings so MoviBox can search.",
                    _ => "The last check failed. Open the monitor to see why.",
                }
                .into()
            }),
            "A monitor needs attention. Open MoviBox to see why.",
        ),
        "found" => (
            "found",
            "Found, downloading",
            match outcome["found"].as_u64().unwrap_or(1) {
                0 | 1 => "Download started.".into(),
                count => format!("{count} downloads started."),
            },
            "A monitor found something and started downloading.",
        ),
        "searching" if week => (
            "stale",
            "Still searching",
            format!(
                "Nothing found for 7 days. {}",
                reason
                    .unwrap_or_else(|| "Lower the quality in the monitor or keep waiting.".into())
            ),
            "A monitor has found nothing for 7 days.",
        ),
        _ => return None,
    };
    Some(Part {
        kind: kind.into(),
        title: title.into(),
        body: format!("{name}: {said}"),
        private: private.into(),
        group: strv(after, "id").into(),
        target: json!({"page":"monitoring","id":strv(after, "id")}),
    })
}

/// A system notification as it leaves, or as it waits for quiet hours to end.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Note {
    pub(super) kind: String,
    pub(super) title: String,
    pub(super) body: String,
}

/// "While you were away": one notification for everything quiet hours held back.
pub(super) fn summary(mut held: Vec<Note>) -> Option<Note> {
    if held.len() < 2 {
        return held.pop();
    }
    let count = |kinds: &[&str]| {
        held.iter()
            .filter(|note| kinds.contains(&note.kind.as_str()))
            .count()
    };
    let mut phrases = Vec::new();
    match count(&["ready", "upgraded"]) {
        0 => {}
        ready => phrases.push(format!("{} ready", downloads(ready))),
    }
    match count(&["failed", "attention"]) {
        0 => {}
        1 => phrases.push("1 needs attention".into()),
        problems => phrases.push(format!("{problems} need attention")),
    }
    match count(&["found"]) {
        0 => {}
        found => phrases.push(format!("{} started", downloads(found))),
    }
    match count(&["stale"]) {
        0 => {}
        1 => phrases.push("1 monitor still searching".into()),
        stale => phrases.push(format!("{stale} monitors still searching")),
    }
    Some(Note {
        kind: "summary".into(),
        title: "While you were away".into(),
        body: sentence(&phrases.join(", ")),
    })
}
