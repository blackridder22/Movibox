//! Only the release build chooses the update server and trusted public key.
//!
//! This file holds what every system shares: where the feed is, what MoviBox does with a newer
//! version it has found, and how it remembers an install it started. `desktop.rs` fetches and
//! installs the update on a computer, through Tauri's updater. `android.rs` fetches the package
//! on a phone and hands it to Android; `package.rs` reads the phone's feed and checks the package.
#[cfg(target_os = "android")]
mod android;
#[cfg(desktop)]
mod desktop;
#[cfg(any(target_os = "android", test))]
mod package;

#[cfg(target_os = "android")]
pub(crate) use android::{start, Updates};
#[cfg(desktop)]
pub(crate) use desktop::{start, Updates};

use crate::moviebox::Runtime;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

const CURRENT: &str = env!("CARGO_PKG_VERSION");

/// A debug build may read its feed from the computer it was built on, which is how an update is
/// rehearsed before a release exists. `10.0.2.2` is that computer as an Android emulator sees it.
/// A release build accepts nothing but HTTPS.
fn rehearsal(url: &url::Url) -> bool {
    cfg!(debug_assertions)
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "10.0.2.2"))
}

fn configuration(endpoint: &str, key: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(endpoint).map_err(|_| "This build has no update feed configured")?;
    if !(url.scheme() == "https" || rehearsal(&url))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || key.trim().is_empty()
    {
        return Err("Updates require an HTTPS feed and a trusted signing public key".into());
    }
    Ok(url)
}

/// A phone reads a feed of its own: its package is built and published apart from the desktop
/// files. Both are signed with the same update key.
#[cfg(target_os = "android")]
const ENDPOINT: Option<&str> = option_env!("MOVIBOX_ANDROID_UPDATE_ENDPOINT");
#[cfg(not(target_os = "android"))]
const ENDPOINT: Option<&str> = option_env!("MOVIBOX_UPDATE_ENDPOINT");

fn release_config() -> Result<(url::Url, &'static str), String> {
    let key = option_env!("MOVIBOX_UPDATE_PUBLIC_KEY").unwrap_or("");
    Ok((configuration(ENDPOINT.unwrap_or(""), key)?, key))
}

/// What MoviBox does with a newer version it has found.
#[derive(Debug, PartialEq)]
enum Step {
    /// Install it without asking: now on a computer, once the phone is not in use on a phone.
    Install,
    /// Say that it installs the next time MoviBox starts.
    Announce,
    /// Wait until the user says so.
    Offer,
}

impl Step {
    /// The name the interface knows the step by.
    fn name(&self) -> &'static str {
        match self {
            Step::Install => "install",
            Step::Announce => "announce",
            Step::Offer => "offer",
        }
    }
}

/// MoviBox installs by itself only while it starts, when a restart interrupts nobody. A version
/// it already tried and did not arrive at is left to the user, so a failing install cannot
/// restart MoviBox over and over. A phone waits for a quiet moment whenever it finds the
/// version, so there every check counts as starting.
fn step(automatic: bool, starting: bool, gave_up: Option<&str>, version: &str) -> Step {
    if !automatic || gave_up == Some(version) {
        Step::Offer
    } else if starting {
        Step::Install
    } else {
        Step::Announce
    }
}

/// How the last install that MoviBox started has ended, as seen when MoviBox starts.
#[derive(Debug, PartialEq)]
enum Outcome {
    Installed(String),
    GaveUp(String),
    Nothing,
}

fn outcome(attempted: Option<&str>, current: &str) -> Outcome {
    let Some(attempted) = attempted else {
        return Outcome::Nothing;
    };
    match (
        semver::Version::parse(attempted),
        semver::Version::parse(current),
    ) {
        (Ok(tried), Ok(running)) if tried == running => Outcome::Installed(attempted.into()),
        (Ok(tried), Ok(running)) if tried > running => Outcome::GaveUp(attempted.into()),
        _ => Outcome::Nothing,
    }
}

/// Where the note about an install sits. A phone hands this place and the note's text to
/// Android, which writes it at the moment it installs.
fn attempt_file(folder: &Path) -> PathBuf {
    folder.join("update-attempt.json")
}

fn attempt_note(version: &str) -> String {
    json!({"version": version, "from": CURRENT}).to_string()
}

/// The version MoviBox was about to install when it last wrote this note.
fn attempted(folder: &Path) -> Option<String> {
    let note: Value = serde_json::from_slice(&std::fs::read(attempt_file(folder)).ok()?).ok()?;
    note["version"].as_str().map(str::to_owned)
}

#[cfg(desktop)]
fn note_attempt(folder: &Path, version: &str) -> Result<(), String> {
    std::fs::create_dir_all(folder)
        .and_then(|_| std::fs::write(attempt_file(folder), attempt_note(version)))
        .map_err(|_| "Could not prepare the update. Nothing was installed.".into())
}

fn forget_attempt(folder: &Path) {
    let _ = std::fs::remove_file(attempt_file(folder));
}

/// Reads how the last install that MoviBox started has ended. The note is kept only while it
/// still says something: that a version did not arrive.
fn recall(folder: &Path, current: &str) -> Outcome {
    let ended = outcome(attempted(folder).as_deref(), current);
    if !matches!(ended, Outcome::GaveUp(_)) {
        forget_attempt(folder);
    }
    ended
}

/// Whether MoviBox may install a newer version without asking. The setting counts only while
/// MoviBox also checks by itself, which is how Settings shows it.
fn automatic(runtime: &Runtime) -> bool {
    runtime.prefs().is_ok_and(|prefs| {
        prefs["autoCheckUpdates"] != false && prefs["autoInstallUpdates"] != false
    })
}

/// A restart ends a monitor's check halfway and the check runs again afterwards. No new check
/// starts while an update installs, so waiting a little lets the ones under way finish.
async fn settle(runtime: &Runtime) {
    for _ in 0..30 {
        if runtime
            .running_rules
            .lock()
            .map_or(true, |running| running.is_empty())
        {
            return;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

const KEPT_BACKUPS: usize = 3;

/// Updates install without anyone watching, so their recovery backups must not pile up.
fn prune_backups(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let mut backups: Vec<_> = entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name.starts_with("before-update-") && name.ends_with(".movibox-backup")
        })
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    backups.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in backups.into_iter().skip(KEPT_BACKUPS) {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_feed_cannot_downgrade_transport_or_omit_trust() {
        assert!(configuration("http://updates.example/latest.json", "public").is_err());
        assert!(
            configuration("https://user:secret@updates.example/latest.json", "public").is_err()
        );
        assert!(configuration("https://updates.example/latest.json", "").is_err());
        assert!(configuration("https://updates.example/latest.json", "public").is_ok());
    }

    #[test]
    fn only_a_debug_build_reads_a_feed_from_its_own_computer() {
        let local = configuration("http://127.0.0.1:8000/latest.json", "public");
        assert_eq!(local.is_ok(), cfg!(debug_assertions));
        let emulator = configuration("http://10.0.2.2:8000/android.json", "public");
        assert_eq!(emulator.is_ok(), cfg!(debug_assertions));
        // Plain HTTP to anywhere else stays refused in every build.
        assert!(configuration("http://192.168.1.20:8000/latest.json", "public").is_err());
    }

    #[test]
    fn installs_by_itself_only_while_starting_and_only_when_allowed() {
        assert_eq!(step(true, true, None, "1.0.1"), Step::Install);
        assert_eq!(step(true, false, None, "1.0.1"), Step::Announce);
        assert_eq!(step(false, true, None, "1.0.1"), Step::Offer);
        assert_eq!(step(false, false, None, "1.0.1"), Step::Offer);
    }

    #[test]
    fn a_version_that_did_not_install_is_not_tried_again_but_the_next_one_is() {
        assert_eq!(step(true, true, Some("1.0.1"), "1.0.1"), Step::Offer);
        assert_eq!(step(true, false, Some("1.0.1"), "1.0.1"), Step::Offer);
        assert_eq!(step(true, true, Some("1.0.1"), "1.0.2"), Step::Install);
    }

    #[test]
    fn the_start_after_an_install_tells_arrived_from_gave_up() {
        assert_eq!(outcome(None, "1.0.0"), Outcome::Nothing);
        assert_eq!(
            outcome(Some("1.0.1"), "1.0.1"),
            Outcome::Installed("1.0.1".into())
        );
        assert_eq!(
            outcome(Some("1.0.1"), "1.0.0"),
            Outcome::GaveUp("1.0.1".into())
        );
        // A newer version was installed by hand in the meantime.
        assert_eq!(outcome(Some("1.0.1"), "1.1.0"), Outcome::Nothing);
        assert_eq!(outcome(Some("not a version"), "1.0.0"), Outcome::Nothing);
    }

    #[test]
    fn the_attempt_note_is_kept_until_forgotten() {
        let folder = std::env::temp_dir().join(format!("movibox-update-{}", uuid::Uuid::new_v4()));
        assert_eq!(attempted(&folder), None);
        note_attempt(&folder, "1.0.1").unwrap();
        assert_eq!(attempted(&folder).as_deref(), Some("1.0.1"));
        forget_attempt(&folder);
        assert_eq!(attempted(&folder), None);
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn the_note_of_an_install_that_arrived_is_dropped_and_of_one_that_did_not_is_kept() {
        let folder = std::env::temp_dir().join(format!("movibox-update-{}", uuid::Uuid::new_v4()));
        note_attempt(&folder, "1.0.1").unwrap();
        assert_eq!(recall(&folder, "1.0.0"), Outcome::GaveUp("1.0.1".into()));
        assert_eq!(attempted(&folder).as_deref(), Some("1.0.1"));
        assert_eq!(recall(&folder, "1.0.1"), Outcome::Installed("1.0.1".into()));
        assert_eq!(attempted(&folder), None);
        assert_eq!(recall(&folder, "1.0.1"), Outcome::Nothing);
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn only_the_newest_update_backups_are_kept() {
        let folder =
            std::env::temp_dir().join(format!("movibox-recovery-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let other = folder.join("MovieBox-2026-01-01.movibox-backup");
        std::fs::write(&other, b"kept").unwrap();
        for index in 0..5 {
            let file = folder.join(format!("before-update-{index}.movibox-backup"));
            std::fs::write(&file, b"backup").unwrap();
            let at = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_000 + index);
            std::fs::File::options()
                .write(true)
                .open(&file)
                .unwrap()
                .set_modified(at)
                .unwrap();
        }
        prune_backups(&folder);
        let mut left: Vec<_> = std::fs::read_dir(&folder)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(
            left,
            [
                "MovieBox-2026-01-01.movibox-backup",
                "before-update-2.movibox-backup",
                "before-update-3.movibox-backup",
                "before-update-4.movibox-backup",
            ]
        );
        let _ = std::fs::remove_dir_all(&folder);
    }
}
