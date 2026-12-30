//! Optional post-download work. Subtitle errors never change the video job's status.
//!
//! `matching` decides how well a subtitle fits a file, `files` turns what a source sends into a
//! subtitle beside the video, `account` keeps the OpenSubtitles session alive, `search` asks the
//! sources for one video, and `tasks` is the queue that does it unattended after a download.
mod account;
mod files;
mod matching;
mod search;
mod tasks;
#[cfg(test)]
mod tests;

use super::{now, requests::Coordinator, Runtime};
use crate::acquisition::AcquisitionState;
use std::{
    collections::HashMap,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, Manager};

// Only the opt-in live checks below need these names.
#[cfg(test)]
use super::{requests::Lane, strv};
#[cfg(test)]
use crate::acquisition::AcquisitionJob;
#[cfg(test)]
use serde_json::{json, Value};
#[cfg(test)]
use std::path::PathBuf;

const API: &str = "https://api.opensubtitles.com/api/v1";
const NO_SOURCE: &str =
    "No subtitle source is connected. Connect OpenSubtitles or add a subtitle add-on in Settings.";

/// What subtitle work shares while the app runs.
#[derive(Clone, Default)]
pub(super) struct Session {
    /// Subtitle requests have their own pacing and cool-downs: a subtitle source that fails
    /// must never put the same add-on's stream searches on hold.
    requests: Coordinator,
    login: Arc<tokio::sync::Mutex<()>>,
    found: Arc<Mutex<HashMap<String, search::Found>>>,
    #[cfg(test)]
    credential: Arc<Mutex<Option<String>>>,
    /// Where tests reach their stand-in for the OpenSubtitles API.
    #[cfg(test)]
    api: Arc<Mutex<Option<String>>>,
}

/// Why a subtitle was not saved. `reason` decides what happens to the task next.
#[derive(Debug)]
pub(super) struct SubtitleError {
    pub reason: &'static str,
    pub message: String,
    /// The earliest moment trying again makes sense, or 0 to follow the usual schedule.
    pub retry_at: i64,
    /// Candidates that turned out unusable and must not be picked again.
    pub rejected: Vec<String>,
}

impl SubtitleError {
    fn temporary(reason: &'static str, message: &str, retry_at: i64) -> Self {
        Self {
            reason,
            message: message.into(),
            retry_at,
            rejected: Vec::new(),
        }
    }
    /// Nothing suitable exists yet; looking again later may find it.
    fn waiting(reason: &'static str, message: &str) -> Self {
        Self::temporary(reason, message, 0)
    }
    /// The account has to be fixed by the user before OpenSubtitles answers again.
    fn account(message: &str) -> Self {
        Self::temporary("authentication", message, 0)
    }
    /// This one candidate cannot be used; another may.
    fn unusable(message: &str) -> Self {
        Self::temporary("unusable", message, 0)
    }
    fn limit(until: i64) -> Self {
        Self::temporary(
            "quota",
            "OpenSubtitles daily download limit reached. MoviBox will try again when it resets.",
            until,
        )
    }
}

#[cfg(test)]
#[path = "live_acceptance.rs"]
mod live_acceptance;

pub(super) fn file_hash(path: &Path) -> Result<(String, u64), String> {
    let mut file = std::fs::File::open(path).map_err(|_| "Video file unavailable")?;
    let size = file
        .metadata()
        .map_err(|_| "Video metadata unavailable")?
        .len();
    if size < 131072 {
        return Err("Video is too small for an OpenSubtitles hash".into());
    }
    let mut hash = size;
    let mut block = [0u8; 65536];
    for offset in [0, size - 65536] {
        file.seek(SeekFrom::Start(offset))
            .map_err(|_| "Video seek failed")?;
        file.read_exact(&mut block)
            .map_err(|_| "Video hash read failed")?;
        for word in block.chunks_exact(8) {
            hash = hash.wrapping_add(u64::from_le_bytes(
                word.try_into().map_err(|_| "Invalid hash block")?,
            ));
        }
    }
    Ok((format!("{hash:016x}"), size))
}

fn auth_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("app.movibox.backend", "opensubtitles")
        .map_err(|_| "Credential store unavailable".into())
}

fn api_base(host: &str) -> Result<String, String> {
    match host.trim_start_matches("https://").trim_end_matches('/') {
        "api.opensubtitles.com" => Ok(API.into()),
        "vip-api.opensubtitles.com" => Ok("https://vip-api.opensubtitles.com/api/v1".into()),
        _ => Err("OpenSubtitles returned an unrecognized API host".into()),
    }
}

/// Whether a subtitle of this language is saved beside the video.
pub(super) fn sidecar_saved(video: &str, language: &str) -> bool {
    !files::language_sidecars(Path::new(video), language).is_empty()
}

// A single durable subtitle consumer cannot hold up cloud preparation (or vice versa).
pub(super) fn start(runtime: Runtime, app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let acquisition = app.state::<AcquisitionState>().inner().clone();
        if let Err(error) = runtime.tidy_subtitle_tasks(&acquisition, true) {
            let _ = runtime.log("error", "subtitles", &error, None);
        }
        for job in acquisition
            .list_jobs()
            .unwrap_or_default()
            .iter()
            .filter(|job| job.status == "done")
        {
            let _ = runtime.schedule_subtitles(job);
        }
        let changed = || {
            let _ = app.emit("movibox://backend-changed", ());
        };
        let mut tidied = now();
        loop {
            match runtime.run_subtitle_task(&acquisition, changed).await {
                Ok(true) => {
                    changed();
                    continue;
                }
                Err(error) => {
                    let _ = runtime.log("warning", "subtitles", &error, None);
                }
                Ok(false) => {}
            }
            if now() - tidied > 3_600_000 {
                tidied = now();
                let _ = runtime.tidy_subtitle_tasks(&acquisition, false);
            }
            tokio::select! {
                _ = runtime.subtitle_wake.notified() => {},
                _ = tokio::time::sleep(std::time::Duration::from_secs(5)) => {},
            }
        }
    });
}
