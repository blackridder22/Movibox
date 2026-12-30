//! Upgrade rules: find a better release for files the library already has, then let the better file
//! take the old one's place. The old file stays on disk unless the rule says to move it to the Trash.
use super::bridge::job_episodes;
use super::scheduler::note;
use super::sources::resolution_height;
use super::{flag, strv, Runtime};
use crate::acquisition::{AcquisitionJob, AcquisitionState};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager};

type Slot = (Option<i32>, Option<i32>);

/// One movie or episode whose best library copy is below the rule's target.
#[derive(Debug, PartialEq)]
struct Wanted {
    slot: Slot,
    height: i64,
    picture: u8,
    files: Vec<String>,
}

/// Where an upgrade rule stands, worked out from the library and the download queue alone.
#[derive(Debug, Default, PartialEq)]
struct Outlook {
    wanted: Vec<Wanted>,
    underway: usize,
    done: usize,
    watched: usize,
    missing: usize,
    unknown: usize,
}

/// What one check did, on top of the outlook.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Report {
    movie: bool,
    target: i64,
    picture: u8,
    queued: usize,
    downloading: usize,
    waiting: usize,
    failed: usize,
    done: usize,
    watched: usize,
    missing: usize,
    unknown: usize,
}

pub(super) fn label(height: i64) -> String {
    if height == 2160 {
        "4K".into()
    } else {
        format!("{height}p")
    }
}

/// "4K Dolby Vision" for a target that also asks for a picture format.
fn target_label(height: i64, picture: u8) -> String {
    let format = match picture {
        0 => return label(height),
        1 => "HDR",
        _ => "Dolby Vision",
    };
    format!("{} {format}", label(height))
}

fn target(rule: &Value) -> i64 {
    resolution_height(strv(rule, "quality"))
}

/// The picture format an upgrade rule also asks for: 0 none, 1 HDR, 2 Dolby Vision.
fn picture_target(rule: &Value) -> u8 {
    match strv(rule, "upgradePicture") {
        "dv" => 2,
        "hdr" => 1,
        _ => 0,
    }
}

fn named(text: &str) -> harbor_core::ParsedStream {
    harbor_core::parser::parse_stream(harbor_core::Stream {
        title: Some(text.into()),
        ..Default::default()
    })
}

fn named_height(name: &str) -> i64 {
    resolution_height(json!(named(name).resolution).as_str().unwrap_or(""))
}

/// The picture format a label or file name states, on the scale of `picture_target`.
fn stated_picture(text: &str) -> u8 {
    use harbor_core::HdrFormat::{Dv, DvHdr10};
    match named(text).hdr_format {
        Some(Dv | DvHdr10) => 2,
        Some(_) => 1,
        None => 0,
    }
}

/// The best quality anything says about a library file. A relinked file can have a better name than
/// its label, and guessing too high only means the file is left alone.
fn file_height(file: &Value) -> i64 {
    let name = Path::new(strv(file, "path"))
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    resolution_height(strv(file, "quality")).max(named_height(name))
}

/// A file that does not say HDR or Dolby Vision anywhere counts as not having it.
fn file_picture(file: &Value) -> u8 {
    let name = Path::new(strv(file, "path"))
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    stated_picture(strv(file, "quality")).max(stated_picture(name))
}

/// Whether one library file is a strictly better copy than another. The picture format only
/// counts for a rule that asked for one.
fn beats(new: &Value, old: &Value, picture: bool) -> bool {
    let (new_height, old_height) = (file_height(new), file_height(old));
    new_height > old_height
        || (picture && new_height == old_height && file_picture(new) > file_picture(old))
}

fn slots(file: &Value, movie: bool) -> Vec<Slot> {
    if movie {
        return vec![(None, None)];
    }
    let season = file["season"].as_i64().unwrap_or(1) as i32;
    file["episodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_i64)
        .map(|episode| (Some(season), Some(episode as i32)))
        .collect()
}

fn selected(rule: &Value, (season, episode): Slot) -> bool {
    rule["season"]
        .as_i64()
        .is_none_or(|wanted| wanted == 0 || season.is_none_or(|s| i64::from(s) == wanted))
        && rule["episodes"].as_array().is_none_or(|wanted| {
            wanted.is_empty() || episode.is_none_or(|e| wanted.contains(&json!(e)))
        })
}

fn job_covers(job: &AcquisitionJob, media: &str, (season, episode): Slot) -> bool {
    job.media_id == media
        && episode.is_none_or(|episode| {
            job.season.or(Some(1)) == season && job_episodes(job).contains(&episode)
        })
}

fn outlook(
    rule: &Value,
    movie: bool,
    library: &[Value],
    jobs: &[AcquisitionJob],
    on_disk: &dyn Fn(&str) -> bool,
    watched: &dyn Fn(Slot) -> bool,
) -> Outlook {
    let (target, picture) = (target(rule), picture_target(rule));
    let meets = |height: i64, stated: u8| height >= target && stated >= picture;
    let media = strv(rule, "mediaId");
    let mut files = BTreeMap::<Slot, Vec<&Value>>::new();
    for file in library.iter().filter(|file| strv(file, "mediaId") == media) {
        for slot in slots(file, movie) {
            if movie || selected(rule, slot) {
                files.entry(slot).or_default().push(file);
            }
        }
    }
    let mut result = Outlook::default();
    for (slot, files) in files {
        let mut jobs = jobs.iter().filter(|job| job_covers(job, media, slot));
        // Finished upgrades of this rule count even when their file was deleted since, so the
        // rule never downloads the same upgrade twice.
        let finished = |job: &AcquisitionJob| {
            let label = job.stream_label.as_deref().unwrap_or("");
            job.status == "done"
                && meets(resolution_height(label), stated_picture(label))
                && (on_disk(&job.path) || job.source_context["ruleId"] == rule["id"])
        };
        if jobs
            .clone()
            .any(|job| !matches!(job.status.as_str(), "done" | "error" | "canceled"))
        {
            result.underway += 1;
            continue;
        }
        if files
            .iter()
            .any(|file| meets(file_height(file), file_picture(file)))
            || jobs.any(finished)
        {
            result.done += 1;
            continue;
        }
        if watched(slot) {
            result.watched += 1;
            continue;
        }
        let present: Vec<_> = files
            .into_iter()
            .filter(|file| on_disk(strv(file, "path")))
            .collect();
        if present.is_empty() {
            result.missing += 1;
            continue;
        }
        let known: Vec<_> = present
            .into_iter()
            .filter(|file| file_height(file) > 0)
            .collect();
        match known
            .iter()
            .map(|file| (file_height(file), file_picture(file)))
            .max()
        {
            None => result.unknown += 1,
            Some((height, picture)) => result.wanted.push(Wanted {
                slot,
                height,
                picture,
                files: known.iter().map(|file| strv(file, "id").into()).collect(),
            }),
        }
    }
    result
}

/// Strictly better than the file, at the target or above, and not a cinema recording. `target` and
/// `current` are a resolution with a picture format; a target without one compares resolution only.
fn is_better(source: &Value, target: (i64, u8), current: (i64, u8)) -> bool {
    let display = &source["display"];
    let mut height = display["height"].as_i64().unwrap_or(0);
    // A pack can be labelled 4K and still hold a smaller file for this episode.
    let named = named_height(strv(&display["file"], "name"));
    if named > 0 {
        height = height.min(named);
    }
    let picture = stated_picture(strv(display, "hdr"));
    // Never a lower resolution than the file has, even when the picture format is the better one.
    let improves = height > current.0 || (target.1 > 0 && picture > current.1);
    if height < target.0 || picture < target.1 || height < current.0 || !improves {
        return false;
    }
    let Ok(stream) = serde_json::from_value::<harbor_core::Stream>(source["raw"].clone()) else {
        return false;
    };
    let origin = json!(harbor_core::parser::parse_stream(stream).source);
    !matches!(
        origin.as_str(),
        None | Some("CAM" | "TS" | "HDTS" | "TC" | "SCR")
    )
}

impl Report {
    fn new(rule: &Value, movie: bool, outlook: &Outlook) -> Self {
        Self {
            movie,
            target: target(rule),
            picture: picture_target(rule),
            downloading: outlook.underway,
            done: outlook.done,
            watched: outlook.watched,
            missing: outlook.missing,
            unknown: outlook.unknown,
            ..Default::default()
        }
    }
    pub(super) fn found(&self) -> bool {
        self.queued + self.downloading > 0
    }
    pub(super) fn complete(&self) -> bool {
        self.movie
            && !self.found()
            && self.waiting + self.failed + self.missing + self.unknown == 0
            && self.done + self.watched > 0
    }
    /// The heading the Monitoring list files the rule under after this check.
    pub(super) fn code(&self) -> &'static str {
        if self.queued > 0 {
            "found"
        } else if self.downloading > 0 {
            "downloading"
        } else if self.failed > 0 {
            "failed"
        } else if self.waiting > 0 {
            "searching"
        } else if self.complete() {
            "done"
        } else {
            "uptodate"
        }
    }
    pub(super) fn message(&self) -> String {
        let target = target_label(self.target, self.picture);
        let mut parts = Vec::new();
        if self.found() {
            parts.push("Upgrade found".to_string());
        }
        for (count, text) in [
            (self.queued, "queued"),
            (self.downloading, "downloading"),
            (self.failed, "failed"),
        ] {
            if count > 0 {
                parts.push(format!("{count} {text}"));
            }
        }
        if self.waiting > 0 {
            parts.push(if self.movie {
                format!("No {target} release yet")
            } else {
                format!("{} waiting for a {target} release", self.waiting)
            });
        }
        if parts.is_empty() {
            parts.push(if self.done > 0 {
                "Nothing left to upgrade".into()
            } else if self.watched + self.missing + self.unknown > 0 {
                "Nothing to upgrade now".into()
            } else {
                "No file in the Library to upgrade".into()
            });
        }
        for (count, text) in [
            (self.watched, "watched, skipped"),
            (self.missing, "missing from disk"),
            (self.unknown, "of unknown quality, left alone"),
        ] {
            if count > 0 {
                parts.push(format!("{count} {text}"));
            }
        }
        parts.join(" · ")
    }
}

/// Library entries that every slot they cover now has a strictly better copy of. `upgrade` is what
/// the download was queued with: the files it may replace and whether the picture format counts.
fn replaced<'a>(library: &'a [Value], upgrade: &Value, new: &Value, movie: bool) -> Vec<&'a Value> {
    let (candidates, picture) = (&upgrade["files"], flag(upgrade, "picture"));
    let better = |old: &Value, slot: &Slot| {
        library.iter().any(|file| {
            file["id"] != old["id"]
                && file["mediaId"] == old["mediaId"]
                && slots(file, movie).contains(slot)
                && beats(file, old, picture)
                && Path::new(strv(file, "path")).is_file()
        })
    };
    let covered = slots(new, movie);
    library
        .iter()
        .filter(|old| {
            let slots = slots(old, movie);
            old["id"] != new["id"]
                && old["mediaId"] == new["mediaId"]
                && candidates
                    .as_array()
                    .is_some_and(|ids| ids.contains(&old["id"]))
                && file_height(old) > 0
                && beats(new, old, picture)
                && slots.iter().any(|slot| covered.contains(slot))
                && slots.iter().all(|slot| better(old, slot))
        })
        .collect()
}

/// Why a replaced file must stay where it is, or `None` when it may go to the Trash.
fn keep_reason(
    old: &Path,
    new: &Path,
    library: &Path,
    downloaded: u64,
    shared: bool,
) -> Option<&'static str> {
    if shared {
        return Some("another Library entry uses it");
    }
    let Ok(old_info) = std::fs::symlink_metadata(old) else {
        return Some("it is not on disk");
    };
    if !old_info.is_file() {
        return Some("it is not a regular file");
    }
    let Some(new_info) = std::fs::metadata(new).ok().filter(|info| info.is_file()) else {
        return Some("the new file is not on disk");
    };
    // The better file is normally larger. Efficient codecs can shrink it, but not to a quarter.
    if new_info.len() == 0 || new_info.len() != downloaded || new_info.len() < old_info.len() / 4 {
        return Some("the size of the new file is not plausible");
    }
    let (Ok(old), Ok(new), Ok(library)) = (
        old.canonicalize(),
        new.canonicalize(),
        library.canonicalize(),
    ) else {
        return Some("its location could not be checked");
    };
    if old == new {
        return Some("it is the new file");
    }
    if !old.starts_with(&library) {
        return Some("it is outside the library folder");
    }
    None
}

fn moved_to_trash(path: &Path) -> bool {
    trash::delete(path).is_ok()
}

impl Runtime {
    fn upgrade_outlook(
        &self,
        rule: &Value,
        movie: bool,
        jobs: &[AcquisitionJob],
    ) -> Result<Outlook, String> {
        let id = strv(rule, "mediaId");
        Ok(outlook(
            rule,
            movie,
            &self.list("library")?,
            jobs,
            &|path| Path::new(path).is_file(),
            &|(season, episode)| self.is_watched(id, season, episode).unwrap_or(false),
        ))
    }

    fn rule_stopped(&self, rule: &Value) -> Result<bool, String> {
        Ok(self.get("rule", strv(rule, "id"))?.is_none_or(|current| {
            current["revision"] != rule["revision"] || strv(&current, "status") == "paused"
        }))
    }

    pub(super) async fn check_upgrades(
        &self,
        app: &AppHandle,
        rule: &Value,
    ) -> Result<Report, String> {
        let id = strv(rule, "mediaId");
        let media = self
            .get("media", id)?
            .ok_or("Title is no longer available")?;
        let kind = strv(&media, "kind");
        let movie = kind == "movie";
        let target = (target(rule), picture_target(rule));
        if target.0 == 0 {
            return Err("Choose 4K, 1080p or 720p as the upgrade target".into());
        }
        let acquisition = app.state::<AcquisitionState>();
        let before = self.upgrade_outlook(rule, movie, &acquisition.list_jobs()?)?;
        let (mut queued, mut waiting, mut failed) = (0, 0, 0);
        for wanted in &before.wanted {
            if self.rule_stopped(rule)? {
                break;
            }
            let (season, episode) = wanted.slot;
            // Episodes are searched one by one. A season pack plan skips episodes that already have
            // a file, which is what an upgrade is about.
            let sources = self
                .sources(
                    id,
                    kind,
                    season,
                    episode,
                    strv(rule, "quality"),
                    strv(rule, "language"),
                )
                .await?;
            let mut better = None;
            for source in &sources {
                let source_id = strv(source, "id");
                if self.get("source", source_id)?.is_some_and(|source| {
                    is_better(&source, target, (wanted.height, wanted.picture))
                }) {
                    better = Some(source_id);
                    break;
                }
            }
            let Some(source_id) = better else {
                waiting += 1;
                continue;
            };
            let _guard = self
                .workflow_commit
                .lock()
                .map_err(|_| "Workflow unavailable")?;
            if self.rule_stopped(rule)? {
                break;
            }
            match self.enqueue_source(
                app,
                &acquisition,
                source_id,
                strv(rule, "destination"),
                strv(rule, "window"),
                strv(rule, "timezone"),
                Some(self.subtitle_policy(Some(rule))?),
                Some(strv(rule, "id")),
            ) {
                // Someone else's download of the same title was already running.
                Ok(job) if job.source_context["sourceId"] != source_id => {}
                Ok(job) => {
                    acquisition.update_job(&job.id, |job| {
                        job.source_context["upgrade"] =
                            json!({"files": wanted.files, "picture": target.1 > 0});
                    })?;
                    queued += 1;
                }
                Err(error) => {
                    failed += 1;
                    self.log("error", "scheduler", &error, Some(strv(rule, "id")))?;
                }
            }
        }
        // Counted again because downloads can start or finish while the sources are searched.
        let after = self.upgrade_outlook(rule, movie, &acquisition.list_jobs()?)?;
        Ok(Report {
            queued,
            downloading: after.underway.saturating_sub(queued),
            waiting,
            failed,
            ..Report::new(rule, movie, &after)
        })
    }

    /// Lets the new library entry take the place of the old ones and remembers their files.
    fn fold_older(&self, new: &str, old: &[String]) -> Result<Vec<Value>, String> {
        let mut db = self.db.lock().map_err(|_| "Database unavailable")?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let read = |id: &str| -> Result<Option<Value>, String> {
            tx.query_row(
                "SELECT payload FROM moviebox_documents WHERE kind='library' AND id=?1",
                [id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|raw| serde_json::from_str(&raw).map_err(|e| e.to_string()))
            .transpose()
        };
        let Some(mut entry) = read(new)? else {
            return Ok(Vec::new());
        };
        let mut folded = Vec::new();
        let mut older = entry["olderFiles"].as_array().cloned().unwrap_or_default();
        for id in old {
            let Some(mut file) = read(id)? else {
                continue;
            };
            let earlier = file.as_object_mut().and_then(|file| {
                file.remove("missing");
                file.remove("olderFiles")
            });
            older.push(file.clone());
            older.extend(
                earlier
                    .and_then(|files| files.as_array().cloned())
                    .unwrap_or_default(),
            );
            folded.push(file);
            tx.execute(
                "DELETE FROM moviebox_documents WHERE kind='library' AND id=?1",
                [id],
            )
            .map_err(|e| e.to_string())?;
            // Without this mark the finished download would be indexed again at the next start.
            tx.execute(
                "INSERT OR REPLACE INTO moviebox_documents(kind,id,payload) VALUES ('hidden-library',?1,'true')",
                [id],
            )
            .map_err(|e| e.to_string())?;
        }
        if !folded.is_empty() {
            entry["olderFiles"] = json!(older);
            tx.execute(
                "UPDATE moviebox_documents SET payload=?2 WHERE kind='library' AND id=?1",
                params![new, entry.to_string()],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(folded)
    }

    fn forget_older(&self, id: &str, older: &str) -> Result<(), String> {
        let Some(mut entry) = self.get("library", id)? else {
            return Ok(());
        };
        if let Some(files) = entry["olderFiles"].as_array_mut() {
            files.retain(|file| strv(file, "id") != older);
        }
        self.put("library", id, &entry)
    }

    /// Whether a library entry, or an older file other than `except`, still points at the path.
    fn path_shared(&self, path: &str, except: &str) -> Result<bool, String> {
        Ok(self.list("library")?.iter().any(|file| {
            strv(file, "path") == path
                || file["olderFiles"].as_array().is_some_and(|files| {
                    files
                        .iter()
                        .any(|file| strv(file, "path") == path && strv(file, "id") != except)
                })
        }))
    }

    /// Runs after the finished upgrade is in the library. Returns whether it replaced a file and
    /// how many of the replaced files went to the Trash.
    fn finish_upgrade(
        &self,
        job: &AcquisitionJob,
        trash: &dyn Fn(&Path) -> bool,
    ) -> Result<(usize, usize), String> {
        let Some(entry) = self.get("library", &job.id)? else {
            return Ok((0, 0));
        };
        let new = Path::new(&job.path);
        if !new.is_file() {
            return Ok((0, 0));
        }
        let library = self.list("library")?;
        let old: Vec<String> = replaced(
            &library,
            &job.source_context["upgrade"],
            &entry,
            job.media_type == "movie",
        )
        .into_iter()
        .map(|file| strv(file, "id").into())
        .collect();
        let folded = self.fold_older(&job.id, &old)?;
        if folded.is_empty() {
            return Ok((0, 0));
        }
        // The option counts as it is now, not as it was when the download started.
        let rule = self.get("rule", strv(&job.source_context, "ruleId"))?;
        if !rule.is_some_and(|rule| {
            flag(&rule, "upgrade")
                && flag(&rule, "trashReplaced")
                && strv(&rule, "status") != "paused"
        }) {
            self.log(
                "info",
                "library",
                "Library entry upgraded; older file kept on disk",
                Some(&job.id),
            )?;
            return Ok((folded.len(), 0));
        }
        let preferences = self.prefs()?;
        let mut moved = 0;
        for file in &folded {
            let (path, id) = (strv(file, "path"), strv(file, "id"));
            let reason = keep_reason(
                Path::new(path),
                new,
                Path::new(strv(&preferences, "folder")),
                job.received_bytes,
                self.path_shared(path, id)?,
            )
            .or_else(|| (!trash(Path::new(path))).then_some("the system Trash refused it"));
            if let Some(reason) = reason {
                self.log(
                    "warning",
                    "library",
                    &format!("Library entry upgraded; older file kept because {reason}"),
                    Some(&job.id),
                )?;
                continue;
            }
            moved += 1;
            self.forget_older(&job.id, id)?;
            self.log(
                "info",
                "library",
                "Library entry upgraded; older file moved to the system Trash",
                Some(&job.id),
            )?;
        }
        Ok((folded.len(), moved))
    }

    /// Says on the rule what became of its download, without waiting for the next check.
    fn settle_rule(
        &self,
        job: &AcquisitionJob,
        jobs: &[AcquisitionJob],
        outcome: &str,
    ) -> Result<(), String> {
        let id = strv(&job.source_context, "ruleId");
        let _guard = self
            .workflow_commit
            .lock()
            .map_err(|_| "Workflow unavailable")?;
        let Some(mut rule) = self.get("rule", id)? else {
            return Ok(());
        };
        // A running check reports the state itself when it ends.
        if !flag(&rule, "upgrade") || flag(&rule, "running") {
            return Ok(());
        }
        let movie = job.media_type == "movie";
        let outlook = self.upgrade_outlook(&rule, movie, jobs)?;
        let mut message = outcome.to_string();
        if outlook.underway > 0 {
            message = format!("{message} · {} downloading", outlook.underway);
        }
        let mut report = Report::new(&rule, movie, &outlook);
        report.waiting = outlook.wanted.len();
        rule["upgradeFound"] = json!(report.found());
        if strv(&rule, "status") != "paused" {
            rule["status"] = json!(if report.complete() {
                "complete"
            } else {
                "active"
            });
        }
        note(&mut rule, &message);
        self.update_rule_revision(id, &rule["revision"].clone(), &rule)
    }

    /// The user's own request to clean up, so it may also reach files outside the library folder,
    /// like removing a Library entry does.
    pub(super) fn trash_older(&self, id: &str, older: &str) -> Result<Value, String> {
        self.trash_older_with(id, older, &moved_to_trash)
    }

    fn trash_older_with(
        &self,
        id: &str,
        older: &str,
        trash: &dyn Fn(&Path) -> bool,
    ) -> Result<Value, String> {
        let entry = self.get("library", id)?.ok_or("Library entry not found")?;
        let file = entry["olderFiles"]
            .as_array()
            .and_then(|files| files.iter().find(|file| strv(file, "id") == older))
            .ok_or("This older file is no longer listed")?;
        let (old, new) = (
            Path::new(strv(file, "path")),
            Path::new(strv(&entry, "path")),
        );
        if std::fs::symlink_metadata(old).is_err() {
            self.forget_older(id, older)?;
            return Ok(json!({"trashed": false}));
        }
        if !new.is_file() {
            return Err("The newer file is not on disk, so the older one was kept".into());
        }
        if !old.is_file() {
            return Err("The older path is not a local file".into());
        }
        if old.canonicalize().ok() == new.canonicalize().ok()
            || self.path_shared(strv(file, "path"), older)?
        {
            return Err("The Library still uses this file, so it was kept".into());
        }
        if !trash(old) {
            return Err("Could not move file to the system Trash".into());
        }
        self.forget_older(id, older)?;
        self.log(
            "info",
            "library",
            "Older library file moved to the system Trash",
            Some(id),
        )?;
        Ok(json!({"trashed": true}))
    }

    /// Removing an upgraded entry must not make the library forget the older file it replaced.
    pub(super) fn restore_older(&self, entry: &Value) -> Result<(), String> {
        for file in entry["olderFiles"].as_array().into_iter().flatten() {
            let id = strv(file, "id");
            if id.is_empty() || !Path::new(strv(file, "path")).is_file() {
                continue;
            }
            self.remove("hidden-library", id)?;
            self.put("library", id, file)?;
        }
        Ok(())
    }
}

fn upgraded_label(job: &AcquisitionJob, quality: &str) -> String {
    match (job.season, job.episode) {
        (Some(season), Some(episode)) => {
            format!("S{season:02}E{episode:02} upgraded to {quality}")
        }
        _ => format!("Upgraded to {quality}"),
    }
}

/// Follows an upgrade download to its end. Called on every status change, so it leaves early.
pub(super) fn download_changed(app: &AppHandle, job: &AcquisitionJob) {
    if job.source_context.get("upgrade").is_none()
        || !matches!(job.status.as_str(), "done" | "error" | "canceled")
    {
        return;
    }
    let (app, job) = (app.clone(), job.clone());
    // The Trash and the disk can be slow, and the caller is the download worker.
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<Runtime>();
        let stated = job.stream_label.as_deref().unwrap_or("");
        let picture = if flag(&job.source_context["upgrade"], "picture") {
            stated_picture(stated)
        } else {
            0
        };
        let quality = target_label(resolution_height(stated), picture);
        let upgraded = upgraded_label(&job, &quality);
        let outcome = match job.status.as_str() {
            "done" => match runtime.finish_upgrade(&job, &moved_to_trash) {
                Ok((0, _)) => format!("{quality} file downloaded · no older file was replaced"),
                Ok((_, 0)) => format!("{upgraded} · older file kept"),
                Ok((all, moved)) if all == moved => {
                    format!("{upgraded} · older file moved to the Trash")
                }
                Ok(_) => format!("{upgraded} · some older files kept"),
                Err(_) => {
                    let _ = runtime.log(
                        "error",
                        "library",
                        "The finished upgrade could not take the place of the older file",
                        Some(&job.id),
                    );
                    format!("{quality} file downloaded · the Library could not be updated")
                }
            },
            "canceled" => "Upgrade download canceled".into(),
            _ => "Upgrade download failed · see Downloads".into(),
        };
        let settled = app
            .state::<AcquisitionState>()
            .list_jobs()
            .and_then(|jobs| runtime.settle_rule(&job, &jobs, &outcome));
        if settled.is_err() {
            let _ = runtime.log(
                "warning",
                "scheduler",
                "The upgrade rule could not be updated",
                Some(&job.id),
            );
        }
        let _ = app.emit("movibox://backend-changed", ());
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::path::PathBuf;

    fn job(value: Value) -> AcquisitionJob {
        let mut base = json!({"id":"job","mediaId":"film","mediaType":"movie","title":"Film","streamLabel":"4K · English",
            "sourceContext":{},"url":"","path":"/library/new.mkv","status":"done","receivedBytes":0,"attempt":0,"createdAt":0,"updatedAt":0});
        for (key, value) in value.as_object().unwrap() {
            base[key] = value.clone();
        }
        serde_json::from_value(base).unwrap()
    }
    fn movie(id: &str, quality: &str) -> Value {
        json!({"id":id,"mediaId":"film","quality":quality,"season":1,"episodes":[],"path":format!("/library/{id}.mkv")})
    }
    fn episodes(id: &str, quality: &str, season: i32, episodes: &[i32]) -> Value {
        json!({"id":id,"mediaId":"show","quality":quality,"season":season,"episodes":episodes,"path":format!("/library/{id}.mkv")})
    }
    fn movie_rule(quality: &str) -> Value {
        json!({"id":"rule","mediaId":"film","quality":quality,"upgrade":true,"season":1,"episodes":[]})
    }
    fn look(rule: &Value, library: &[Value], jobs: &[AcquisitionJob]) -> Outlook {
        let movie = strv(rule, "mediaId") == "film";
        outlook(rule, movie, library, jobs, &|_| true, &|_| false)
    }
    fn wanted(outlook: &Outlook) -> Vec<Slot> {
        outlook.wanted.iter().map(|wanted| wanted.slot).collect()
    }

    #[test]
    fn only_files_below_the_target_need_an_upgrade() {
        let rule = movie_rule("4K or better");
        let below = look(&rule, &[movie("a", "1080p · English")], &[]);
        assert_eq!(
            below.wanted,
            [Wanted {
                slot: (None, None),
                height: 1080,
                picture: 0,
                files: vec!["a".into()]
            }]
        );
        for quality in ["4K · English", "2160p"] {
            let met = look(&rule, &[movie("a", quality)], &[]);
            assert!(met.wanted.is_empty());
            assert_eq!(met.done, 1);
        }
        // The best copy decides, whatever else is in the library.
        let both = look(&rule, &[movie("a", "1080p"), movie("b", "4K")], &[]);
        assert_eq!((both.wanted.len(), both.done), (0, 1));
        assert_eq!(
            look(
                &movie_rule("1080p or better"),
                &[movie("a", "1080p · English")],
                &[]
            )
            .done,
            1
        );
        let other = json!({"id":"x","mediaId":"other","quality":"720p","path":"/library/x.mkv"});
        assert_eq!(look(&rule, &[other], &[]), Outlook::default());
    }

    #[test]
    fn unknown_quality_missing_and_watched_files_are_left_alone() {
        let rule = movie_rule("4K or better");
        let unknown = look(&rule, &[movie("a", "Unknown quality · English")], &[]);
        assert_eq!((unknown.wanted.len(), unknown.unknown), (0, 1));
        let library = [movie("a", "1080p")];
        let gone = outlook(&rule, true, &library, &[], &|_| false, &|_| false);
        assert_eq!((gone.wanted.len(), gone.missing), (0, 1));
        let seen = outlook(&rule, true, &library, &[], &|_| true, &|_| true);
        assert_eq!((seen.wanted.len(), seen.watched), (0, 1));
        // A relinked file can be better than its label.
        let mut relinked = movie("a", "1080p · English");
        relinked["path"] = json!("/library/Film.2019.2160p.WEB-DL.mkv");
        assert_eq!(look(&rule, &[relinked], &[]).done, 1);
    }

    #[test]
    fn an_upgrade_that_is_queued_running_or_finished_is_never_requested_again() {
        let rule = movie_rule("4K or better");
        let library = [movie("a", "1080p")];
        for status in [
            "queued",
            "downloading",
            "scheduled",
            "paused",
            "resolving",
            "canceling",
        ] {
            let outlook = look(&rule, &library, &[job(json!({"status":status}))]);
            assert_eq!((outlook.wanted.len(), outlook.underway), (0, 1), "{status}");
        }
        for status in ["error", "canceled"] {
            assert_eq!(
                look(&rule, &library, &[job(json!({"status":status}))])
                    .wanted
                    .len(),
                1
            );
        }
        assert_eq!(look(&rule, &library, &[job(json!({}))]).done, 1);
        // The file was deleted after this rule downloaded it.
        let own = job(json!({"sourceContext":{"ruleId":"rule"}}));
        let gone = |path: &str| path != "/library/new.mkv";
        assert_eq!(
            outlook(&rule, true, &library, &[own], &gone, &|_| false).done,
            1
        );
        assert_eq!(
            outlook(&rule, true, &library, &[job(json!({}))], &gone, &|_| false)
                .wanted
                .len(),
            1
        );
        // The download the file came from is not an upgrade of itself.
        let first = job(json!({"id":"a","streamLabel":"1080p · English"}));
        assert_eq!(look(&rule, &library, &[first]).wanted.len(), 1);
    }

    #[test]
    fn season_and_episode_filters_choose_the_files() {
        let library = [
            episodes("one", "1080p", 1, &[1, 2]),
            episodes("two", "720p", 1, &[3]),
            episodes("three", "4K", 1, &[4]),
            episodes("four", "1080p", 2, &[1]),
        ];
        let mut rule =
            json!({"id":"rule","mediaId":"show","quality":"4K or better","season":1,"episodes":[]});
        let season = look(&rule, &library, &[]);
        assert_eq!(
            wanted(&season),
            [(Some(1), Some(1)), (Some(1), Some(2)), (Some(1), Some(3))]
        );
        assert_eq!(season.done, 1);
        rule["episodes"] = json!([2, 4]);
        assert_eq!(wanted(&look(&rule, &library, &[])), [(Some(1), Some(2))]);
        rule["season"] = json!(0);
        rule["episodes"] = json!([]);
        assert_eq!(look(&rule, &library, &[]).wanted.len(), 4);
        let running = job(
            json!({"mediaId":"show","mediaType":"series","season":1,"status":"downloading","sourceContext":{"episodes":[1,2]}}),
        );
        let outlook = look(&rule, &library, &[running]);
        assert_eq!(outlook.underway, 2);
        assert_eq!(wanted(&outlook), [(Some(1), Some(3)), (Some(2), Some(1))]);
    }

    #[test]
    fn only_a_strictly_better_release_counts() {
        let source = |height: i64, title: &str, file: &str| json!({"raw":{"title":title,"addonId":"a","addonName":"A"},"display":{"height":height,"file":{"name":file}}});
        let uhd = "Film.2019.2160p.WEB-DL.mkv";
        let is_better = |source: &Value, target: i64, current: i64| {
            super::is_better(source, (target, 0), (current, 0))
        };
        assert!(is_better(&source(2160, uhd, ""), 2160, 1080));
        assert!(!is_better(&source(2160, uhd, ""), 2160, 2160));
        assert!(!is_better(
            &source(1080, "Film.2019.1080p.WEB-DL.mkv", ""),
            2160,
            720
        ));
        assert!(!is_better(
            &source(1080, "Film.2019.1080p.WEB-DL.mkv", ""),
            1080,
            1080
        ));
        assert!(is_better(&source(2160, uhd, ""), 1080, 720));
        assert!(!is_better(
            &source(2160, "Film.2019.2160p.HDCAM.mkv", ""),
            2160,
            1080
        ));
        // The pack says 4K, the file for this episode does not.
        assert!(!is_better(
            &source(2160, "Show.S01.2160p", "Show.S01E01.1080p.mkv"),
            2160,
            720
        ));
        assert!(!is_better(
            &json!({"raw":{},"display":{"height":2160}}),
            2160,
            1080
        ));
    }

    #[test]
    fn a_picture_target_makes_hdr_and_dolby_vision_count() {
        let source = |height: i64, hdr: Value| json!({"raw":{"title":"Film.2019.WEB-DL.mkv","addonId":"a","addonName":"A"},"display":{"height":height,"hdr":hdr}});
        let (sdr, hdr, vision) = (
            source(2160, Value::Null),
            source(2160, json!("HDR10+")),
            source(2160, json!("Dolby Vision")),
        );
        // Asked for Dolby Vision: a 4K file without it is replaced by one that has it, and only that.
        assert!(is_better(&vision, (2160, 2), (2160, 0)));
        assert!(is_better(&vision, (2160, 2), (2160, 1)));
        assert!(!is_better(&hdr, (2160, 2), (2160, 0)));
        assert!(!is_better(&vision, (2160, 2), (2160, 2)));
        // Asked for HDR: Dolby Vision is HDR too, plain 4K is not.
        assert!(is_better(&hdr, (2160, 1), (1080, 0)));
        assert!(is_better(&vision, (2160, 1), (2160, 0)));
        assert!(!is_better(&sdr, (2160, 1), (1080, 0)));
        // A better picture never costs resolution.
        assert!(!is_better(
            &source(1080, json!("Dolby Vision")),
            (1080, 2),
            (2160, 0)
        ));
        // Without a picture target nothing changes: same resolution is not an upgrade.
        assert!(!is_better(&vision, (2160, 0), (2160, 0)));

        let mut rule = movie_rule("4K or better");
        rule["upgradePicture"] = json!("dv");
        let plain = look(&rule, &[movie("a", "4K · WEB-DL · English")], &[]);
        assert_eq!(
            plain.wanted,
            [Wanted {
                slot: (None, None),
                height: 2160,
                picture: 0,
                files: vec!["a".into()]
            }]
        );
        let met = look(
            &rule,
            &[movie("a", "4K · WEB-DL · Dolby Vision · English")],
            &[],
        );
        assert_eq!((met.wanted.len(), met.done), (0, 1));
        // The file name can say what the label does not.
        let mut relinked = movie("a", "4K");
        relinked["path"] = json!("/library/Film.2019.2160p.DV.HDR10.mkv");
        assert_eq!(look(&rule, &[relinked], &[]).done, 1);
        rule["upgradePicture"] = json!("hdr");
        assert_eq!(look(&rule, &[movie("a", "4K · HDR10")], &[]).done, 1);
        // A finished download only settles the rule when it has the picture that was asked for.
        let library = [movie("a", "4K")];
        assert_eq!(look(&rule, &library, &[job(json!({}))]).wanted.len(), 1);
        let finished = job(json!({"streamLabel":"4K · WEB-DL · HDR10 · English"}));
        assert_eq!(look(&rule, &library, &[finished]).done, 1);
        let report = Report::new(&rule, true, &Outlook::default());
        assert_eq!(
            Report {
                waiting: 1,
                ..report
            }
            .message(),
            "No 4K HDR release yet"
        );
        assert_eq!(target_label(2160, 2), "4K Dolby Vision");
    }

    #[test]
    fn a_same_resolution_file_is_replaced_only_for_a_picture_upgrade() {
        let f = files();
        let with_path = |mut file: Value, path: &Path| {
            file["path"] = json!(path.to_str().unwrap());
            file
        };
        let old = with_path(movie("old", "4K · WEB-DL · English"), &f.old);
        let new = with_path(movie("new", "4K · WEB-DL · Dolby Vision · English"), &f.new);
        let library = [old.clone(), new.clone()];
        let queued = |picture: bool| json!({"files":["old"],"picture":picture});
        assert_eq!(replaced(&library, &queued(true), &new, true), [&old]);
        assert!(replaced(&library, &queued(false), &new, true).is_empty());
        assert!(replaced(&library, &queued(true), &old, true).is_empty());
    }

    #[test]
    fn reports_say_what_happened_and_when_a_movie_is_finished() {
        let report =
            |outlook: Outlook, movie| Report::new(&movie_rule("4K or better"), movie, &outlook);
        let done = report(
            Outlook {
                done: 1,
                ..Default::default()
            },
            true,
        );
        assert!(done.complete());
        assert_eq!(done.message(), "Nothing left to upgrade");
        let series = report(
            Outlook {
                done: 8,
                ..Default::default()
            },
            false,
        );
        assert!(!series.complete());
        assert_eq!(series.message(), "Nothing left to upgrade");
        let running = report(
            Outlook {
                underway: 2,
                unknown: 1,
                ..Default::default()
            },
            false,
        );
        assert!(running.found());
        assert_eq!(
            running.message(),
            "Upgrade found · 2 downloading · 1 of unknown quality, left alone"
        );
        let waiting = Report {
            waiting: 1,
            ..report(Outlook::default(), true)
        };
        assert!(!waiting.found() && !waiting.complete());
        assert_eq!(waiting.message(), "No 4K release yet");
        let empty = report(Outlook::default(), true);
        assert!(!empty.complete());
        assert_eq!(empty.message(), "No file in the Library to upgrade");
    }

    struct Files {
        _dir: tempfile::TempDir,
        root: PathBuf,
        library: PathBuf,
        old: PathBuf,
        new: PathBuf,
    }
    fn files() -> Files {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let library = root.join("library");
        std::fs::create_dir(&library).unwrap();
        let (old, new) = (library.join("old.mkv"), library.join("new.mkv"));
        std::fs::write(&old, vec![0; 400]).unwrap();
        std::fs::write(&new, vec![0; 900]).unwrap();
        Files {
            _dir: dir,
            root,
            library,
            old,
            new,
        }
    }

    #[test]
    fn the_trash_guard_refuses_every_doubtful_file() {
        let f = files();
        let keep = |old: &Path, new: &Path, downloaded, shared| {
            keep_reason(old, new, &f.library, downloaded, shared)
        };
        assert_eq!(keep(&f.old, &f.new, 900, false), None);
        assert!(keep(&f.old, &f.new, 900, true).is_some());
        assert!(keep(&f.old, &f.new, 901, false).is_some());
        assert!(keep(&f.new, &f.new, 900, false).is_some());
        let dotted = f.library.join(".").join("new.mkv");
        assert!(keep(&dotted, &f.new, 900, false).is_some());
        assert!(keep(&f.old, &f.library.join("absent.mkv"), 900, false).is_some());
        assert!(keep(&f.library.join("absent.mkv"), &f.new, 900, false).is_some());
        assert!(keep(&f.library, &f.new, 900, false).is_some());
        let small = f.library.join("small.mkv");
        std::fs::write(&small, vec![0; 99]).unwrap();
        assert!(keep(&f.old, &small, 99, false).is_some());
        std::fs::write(&small, []).unwrap();
        assert!(keep(&f.old, &small, 0, false).is_some());
        let outside = f.root.join("outside.mkv");
        std::fs::write(&outside, vec![0; 400]).unwrap();
        assert!(keep(&outside, &f.new, 900, false).is_some());
        let escaping = f.library.join("..").join("outside.mkv");
        assert!(keep(&escaping, &f.new, 900, false).is_some());
        #[cfg(unix)]
        {
            let link = f.library.join("link.mkv");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(keep(&link, &f.new, 900, false).is_some());
        }
        assert!(keep_reason(&f.old, &f.new, &f.root.join("absent"), 900, false).is_some());
    }

    fn upgraded(f: &Files, rule: Value) -> (Runtime, AcquisitionJob) {
        let runtime = crate::moviebox::tests::test_runtime(&f.root.join("db"));
        runtime
            .put(
                "settings",
                "preferences",
                &json!({"folder": f.library.to_str().unwrap()}),
            )
            .unwrap();
        runtime
            .put("media", "film", &json!({"id":"film","kind":"movie"}))
            .unwrap();
        runtime.put("rule", "rule", &rule).unwrap();
        for (id, quality, path) in [
            ("old", "1080p · English", &f.old),
            ("new", "4K · English", &f.new),
        ] {
            runtime
                .put(
                    "library",
                    id,
                    &json!({"id":id,"mediaId":"film","quality":quality,"season":1,"episodes":[],"path":path.to_str().unwrap()}),
                )
                .unwrap();
        }
        let job = job(
            json!({"id":"new","path":f.new.to_str().unwrap(),"receivedBytes":900,
            "sourceContext":{"ruleId":"rule","upgrade":{"files":["old"]}}}),
        );
        (runtime, job)
    }

    #[test]
    fn a_finished_upgrade_replaces_the_entry_and_keeps_the_older_file() {
        let f = files();
        let mut rule = movie_rule("4K or better");
        rule["revision"] = json!(3);
        rule["status"] = json!("active");
        rule["upgradeFound"] = json!(true);
        let (runtime, job) = upgraded(&f, rule);
        let never = |_: &Path| -> bool { panic!("the option is off") };
        assert_eq!(runtime.finish_upgrade(&job, &never).unwrap(), (1, 0));
        let library = runtime.list("library").unwrap();
        assert_eq!(library.len(), 1);
        assert_eq!(library[0]["id"], "new");
        assert_eq!(library[0]["olderFiles"][0]["id"], "old");
        assert!(f.old.is_file());
        assert!(runtime.get("hidden-library", "old").unwrap().is_some());
        // A second run finds nothing to replace.
        assert_eq!(runtime.finish_upgrade(&job, &never).unwrap(), (0, 0));
        runtime
            .settle_rule(&job, &[job.clone()], "Upgraded to 4K · older file kept")
            .unwrap();
        let rule = runtime.get("rule", "rule").unwrap().unwrap();
        assert_eq!(rule["status"], "complete");
        assert_eq!(rule["upgradeFound"], false);
        assert_eq!(rule["result"], "Upgraded to 4K · older file kept");
        // Removing the new entry gives the older file its place back.
        runtime.remove("library", "new").unwrap();
        runtime.restore_older(&library[0]).unwrap();
        assert_eq!(
            runtime.get("library", "old").unwrap().unwrap()["quality"],
            "1080p · English"
        );
        assert!(runtime.get("hidden-library", "old").unwrap().is_none());
    }

    #[test]
    fn a_running_or_changed_rule_is_not_overwritten_by_a_finished_download() {
        let f = files();
        let mut rule = movie_rule("4K or better");
        rule["running"] = json!(true);
        rule["result"] = json!("Checking sources…");
        let (runtime, job) = upgraded(&f, rule.clone());
        runtime.settle_rule(&job, &[], "Upgraded").unwrap();
        assert_eq!(runtime.get("rule", "rule").unwrap().unwrap(), rule);
        rule["running"] = json!(false);
        rule["upgrade"] = json!(false);
        runtime.put("rule", "rule", &rule).unwrap();
        runtime.settle_rule(&job, &[], "Upgraded").unwrap();
        assert_eq!(runtime.get("rule", "rule").unwrap().unwrap(), rule);
        let mut episode = job.clone();
        (episode.season, episode.episode) = (Some(1), Some(2));
        assert_eq!(upgraded_label(&job, "4K"), "Upgraded to 4K");
        assert_eq!(upgraded_label(&episode, "4K"), "S01E02 upgraded to 4K");
    }

    #[test]
    fn a_failed_upgrade_no_longer_counts_as_found() {
        let f = files();
        let mut rule = movie_rule("4K or better");
        rule["revision"] = json!(1);
        rule["status"] = json!("active");
        rule["upgradeFound"] = json!(true);
        let (runtime, mut job) = upgraded(&f, rule);
        runtime.remove("library", "new").unwrap();
        job.status = "error".into();
        runtime
            .settle_rule(&job, &[job.clone()], "Upgrade download failed")
            .unwrap();
        let rule = runtime.get("rule", "rule").unwrap().unwrap();
        assert_eq!(rule["status"], "active");
        assert_eq!(rule["upgradeFound"], false);
    }

    #[test]
    fn the_older_file_goes_to_the_trash_only_when_the_rule_says_so() {
        let mut rule = movie_rule("4K or better");
        rule["trashReplaced"] = json!(true);
        let asked = RefCell::new(Vec::new());
        let trash = |path: &Path| {
            asked.borrow_mut().push(path.to_path_buf());
            true
        };
        let f = files();
        let (runtime, job) = upgraded(&f, rule.clone());
        assert_eq!(runtime.finish_upgrade(&job, &trash).unwrap(), (1, 1));
        assert_eq!(*asked.borrow(), [f.old.clone()]);
        assert_eq!(
            runtime.get("library", "new").unwrap().unwrap()["olderFiles"],
            json!([])
        );
        assert!(runtime
            .logs(None)
            .unwrap()
            .iter()
            .all(|entry| !entry.to_string().contains("old.mkv")));

        // Paused, no longer an upgrade rule, or gone: the file stays.
        for (key, value) in [("status", json!("paused")), ("upgrade", json!(false))] {
            let f = files();
            let mut rule = rule.clone();
            rule[key] = value;
            let (runtime, job) = upgraded(&f, rule);
            assert_eq!(runtime.finish_upgrade(&job, &trash).unwrap(), (1, 0));
        }
        let f = files();
        let (runtime, job) = upgraded(&f, rule.clone());
        runtime.remove("rule", "rule").unwrap();
        assert_eq!(runtime.finish_upgrade(&job, &trash).unwrap(), (1, 0));
        // The Trash refuses, or the new file is cut short: the file stays and stays listed.
        let f = files();
        let (runtime, job) = upgraded(&f, rule.clone());
        assert_eq!(runtime.finish_upgrade(&job, &|_| false).unwrap(), (1, 0));
        assert_eq!(
            runtime.get("library", "new").unwrap().unwrap()["olderFiles"][0]["id"],
            "old"
        );
        let f = files();
        let (runtime, mut job) = upgraded(&f, rule);
        job.received_bytes = 9000;
        assert_eq!(runtime.finish_upgrade(&job, &trash).unwrap(), (1, 0));
        assert_eq!(asked.borrow().len(), 1);
    }

    #[test]
    fn a_file_with_several_episodes_waits_until_all_of_them_are_upgraded() {
        let f = files();
        let with_path = |mut file: Value, path: &Path| {
            file["path"] = json!(path.to_str().unwrap());
            file
        };
        let old = with_path(episodes("old", "720p", 1, &[1, 2]), &f.old);
        let first = with_path(episodes("first", "4K", 1, &[1]), &f.new);
        let second = with_path(episodes("second", "4K", 1, &[2]), &f.new);
        let ids = json!({"files":["old"]});
        let library = [old.clone(), first.clone()];
        assert!(replaced(&library, &ids, &first, false).is_empty());
        let library = [old.clone(), first, second.clone()];
        assert_eq!(replaced(&library, &ids, &second, false), [&old]);
        // Files the upgrade was not queued for are never touched.
        assert!(replaced(&library, &json!({"files":[]}), &second, false).is_empty());
        let same = [old.clone(), episodes("same", "720p", 1, &[1, 2])];
        assert!(replaced(&same, &ids, &same[1], false).is_empty());
    }

    #[test]
    fn cleaning_up_an_older_file_needs_the_newer_one() {
        let f = files();
        let (runtime, job) = upgraded(&f, movie_rule("4K or better"));
        runtime.finish_upgrade(&job, &|_| false).unwrap();
        assert!(runtime.trash_older_with("new", "other", &|_| true).is_err());
        assert!(runtime.trash_older_with("new", "old", &|_| false).is_err());
        let hidden = f.root.join("moved.mkv");
        std::fs::rename(&f.new, &hidden).unwrap();
        assert!(runtime.trash_older_with("new", "old", &|_| true).is_err());
        std::fs::rename(&hidden, &f.new).unwrap();
        assert_eq!(
            runtime.trash_older_with("new", "old", &|_| true).unwrap(),
            json!({"trashed": true})
        );
        assert_eq!(
            runtime.get("library", "new").unwrap().unwrap()["olderFiles"],
            json!([])
        );
    }

    #[test]
    fn an_older_file_that_is_already_gone_is_only_taken_off_the_list() {
        let f = files();
        let (runtime, job) = upgraded(&f, movie_rule("4K or better"));
        runtime.finish_upgrade(&job, &|_| false).unwrap();
        std::fs::remove_file(&f.old).unwrap();
        assert_eq!(
            runtime
                .trash_older_with("new", "old", &|_| panic!("nothing to move"))
                .unwrap(),
            json!({"trashed": false})
        );
    }

    #[test]
    fn saving_an_upgrade_rule_needs_a_target_and_leaves_other_rules_alone() {
        let f = files();
        let (runtime, _) = upgraded(&f, movie_rule("4K or better"));
        let base = json!({"id":"r","name":"Film","mediaId":"film","quality":"4K or better","language":"Any language","scheduleMode":"manual",
            "timezone":"UTC","window":"Any time","destination":f.library.to_str().unwrap()});
        let plain = runtime.save_rule(base.clone()).unwrap();
        for key in ["upgrade", "trashReplaced", "upgradeFound"] {
            assert!(plain.get(key).is_none(), "{key}");
        }
        let mut upgrade = base;
        upgrade["upgrade"] = json!(true);
        upgrade["upgradeFound"] = json!(true);
        assert_eq!(
            runtime.save_rule(upgrade.clone()).unwrap()["upgradeFound"],
            false
        );
        upgrade["quality"] = json!("Any quality");
        assert!(runtime.save_rule(upgrade).is_err());
    }
}
