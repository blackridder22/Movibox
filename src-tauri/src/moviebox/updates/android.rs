//! Fetches an update on an Android phone and hands it to Android to install.
//!
//! Android replaces an app only with a package signed by the same key, and it ends the app while
//! it does. So MoviBox fetches the package while it is open, checks it against the release's
//! signature, and leaves it with Android, which installs it once the phone is not in use.
//! `Updater.kt` in the Android project is that half; `package.rs` reads the feed and checks the
//! signature.
use super::{
    attempt_file, attempt_note, attempted, automatic, forget_attempt,
    package::{self, Release},
    prune_backups, recall, rehearsal, release_config, settle, step, Outcome, Step, CURRENT,
};
use crate::moviebox::{device, now, Runtime};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

const GAVE_UP: &str = "MoviBox could not install this version by itself. Install it from here.";
const UNREACHABLE: &str = "Could not check the update feed. Check your connection and try again.";
const UNREADABLE: &str = "The update feed could not be read";
const NOT_FETCHED: &str = "Could not download the update. Check your connection and try again.";
const NOT_KEPT: &str = "Could not save the update on this phone. Check its free space.";
/// Ten times a release package, which is far more than one will ever be.
const LARGEST: u64 = 1 << 30;
const DAY: i64 = 24 * 60 * 60 * 1000;

/// The newer version the last check found.
#[derive(Clone)]
struct Found {
    release: Release,
    /// Its package, once that is on the phone and its signature holds.
    package: Option<PathBuf>,
}

#[derive(Default)]
pub(crate) struct Updates {
    installing: AtomicBool,
    operation: tokio::sync::Mutex<()>,
    found: Mutex<Option<Found>>,
    status: Mutex<Value>,
    /// The version this start of MoviBox arrived at through an update.
    installed: Mutex<Option<String>>,
    /// A version Android was asked to install and MoviBox did not arrive at.
    gave_up: Mutex<Option<String>>,
}

struct InstallationGuard<'a>(&'a AtomicBool);
impl Drop for InstallationGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Why an install that the person asked for did not happen.
enum Stopped {
    Failed(String),
    /// They said no to Android's question. The package stays ready, as this status says.
    Declined(String, Value),
}

impl From<String> for Stopped {
    fn from(message: String) -> Self {
        Stopped::Failed(message)
    }
}

impl From<&str> for Stopped {
    fn from(message: &str) -> Self {
        Stopped::Failed(message.into())
    }
}

fn client(address: &url::Url) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(!rehearsal(address))
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .user_agent(concat!("MoviBox/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "Could not prepare the update request".into())
}

/// Reads the feed. The newest release may hold no package for phones, which is not an error.
async fn feed(endpoint: &url::Url) -> Result<Option<Value>, String> {
    let response = client(endpoint)?
        .get(endpoint.clone())
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| UNREACHABLE)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let body = response
        .error_for_status()
        .map_err(|_| UNREACHABLE)?
        .bytes()
        .await
        .map_err(|_| UNREACHABLE)?;
    if body.len() > 1 << 20 {
        return Err(UNREADABLE.into());
    }
    serde_json::from_slice(&body)
        .map(Some)
        .map_err(|_| UNREADABLE.into())
}

/// Where fetched packages wait: MoviBox's own cache, which no other app can write to.
fn packages(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|_| "MoviBox's cache folder is unavailable")?
        .join("updates"))
}

async fn signed(package: &Path, release: &Release, key: &'static str) -> Result<(), String> {
    let (package, signature) = (package.to_path_buf(), release.signature.clone());
    tauri::async_runtime::spawn_blocking(move || {
        package::verify(
            std::fs::File::open(package).map_err(|_| NOT_KEPT)?,
            &signature,
            key,
        )
    })
    .await
    .map_err(|_| NOT_KEPT)?
}

/// The package of this version from an earlier start, if its signature still holds.
async fn kept(app: &AppHandle, release: &Release, key: &'static str) -> Option<PathBuf> {
    let package = packages(app).ok()?.join(package::file_name(release));
    if !package.is_file() {
        return None;
    }
    if signed(&package, release, key).await.is_err() {
        let _ = std::fs::remove_file(&package);
        return None;
    }
    Some(package)
}

/// Drops what was fetched and what Android was asked to install.
fn clear(app: &AppHandle) {
    device::clear_update();
    if let Ok(folder) = packages(app) {
        let _ = std::fs::remove_dir_all(folder);
    }
}

impl Updates {
    pub(crate) fn installing(&self) -> bool {
        self.installing.load(Ordering::SeqCst)
    }
    pub(crate) fn snapshot(&self) -> Value {
        let mut value = self.status.lock().map(|v| v.clone()).unwrap_or_default();
        if value.is_null() {
            value = if release_config().is_ok() {
                json!({"state":"idle","currentVersion":CURRENT,"message":"Ready to check for updates"})
            } else {
                json!({"state":"unconfigured","currentVersion":CURRENT,"message":"This test build has no update feed. It is updated by installing a newer package over it; your library and settings stay."})
            };
        }
        if let Some(version) = self.installed.lock().ok().and_then(|v| v.clone()) {
            value["installed"] = json!(version);
        }
        value
    }
    fn publish(&self, app: &AppHandle, value: Value) {
        if let Ok(mut status) = self.status.lock() {
            *status = value.clone();
        }
        let _ = app.emit("movibox://update", value);
    }
    fn gave_up(&self) -> Option<String> {
        self.gave_up.lock().ok().and_then(|version| version.clone())
    }
    fn found(&self) -> Option<Found> {
        self.found.lock().ok().and_then(|found| found.clone())
    }
    fn keep(&self, found: Option<Found>) {
        if let Ok(mut kept) = self.found.lock() {
            *kept = found;
        }
    }
    /// `background` is set for a check MoviBox makes by itself. A version that installs without
    /// asking is fetched right after the check.
    pub(crate) async fn check(
        &self,
        app: &AppHandle,
        background: Option<bool>,
    ) -> Result<Value, String> {
        let result = {
            let _operation = self
                .operation
                .try_lock()
                .map_err(|_| "An update operation is already running")?;
            let (endpoint, key) = release_config()?;
            self.publish(
                app,
                json!({"state":"checking","message":"Checking for updates…"}),
            );
            let result = self.look(app, &endpoint, key, background.is_some()).await;
            match &result {
                Ok(status) => self.publish(app, status.clone()),
                Err(error) => self.publish(app, json!({"state":"error","message":error})),
            }
            result
        };
        if let Ok(status) = &result {
            Self::follow(app, status);
        }
        result
    }
    /// A version that installs without asking is fetched as soon as it is found.
    fn follow(app: &AppHandle, status: &Value) {
        if status["state"] != "available" || status["step"] != Step::Install.name() {
            return;
        }
        let app = app.clone();
        let version = status["version"].as_str().unwrap_or_default().to_owned();
        tauri::async_runtime::spawn(async move {
            let updates = app.state::<Arc<Updates>>().inner().clone();
            updates.fetch(&app, &version).await;
        });
    }
    /// The person changed how updates install. A version already found follows the new choice
    /// at once: an install that was waiting for an idle phone is called off, or arranged.
    pub(crate) fn reconsider(&self, app: &AppHandle) {
        // A download or an install under way reads the setting when it gets there.
        let Ok(operation) = self.operation.try_lock() else {
            return;
        };
        let Some(found) = self.found() else { return };
        let planned = self.plan(app, &found, false);
        drop(operation);
        match planned {
            Ok(status) => {
                self.publish(app, status.clone());
                Self::follow(app, &status);
            }
            Err(error) => self.publish(app, json!({"state":"error","message":error})),
        }
    }
    /// What happens to a newer version under the settings as they are now: it is offered,
    /// fetched, or left with Android to install.
    fn plan(&self, app: &AppHandle, found: &Found, background: bool) -> Result<Value, String> {
        let runtime = app.state::<Runtime>().inner().clone();
        match found.package.as_deref().filter(|package| package.is_file()) {
            Some(package) => self.ready(app, &runtime, &found.release, package, background),
            None => Ok(self.available(&runtime, &found.release, background)),
        }
    }
    async fn look(
        &self,
        app: &AppHandle,
        endpoint: &url::Url,
        key: &'static str,
        background: bool,
    ) -> Result<Value, String> {
        let release = match feed(endpoint).await? {
            Some(feed) => package::newer(
                &feed,
                &package::platform(),
                &app.package_info().version.to_string(),
                key,
            )?,
            None => None,
        };
        let Some(release) = release else {
            self.keep(None);
            clear(app);
            return Ok(
                json!({"state":"current","currentVersion":CURRENT,"checkedAt":now(),"message":"MoviBox is up to date."}),
            );
        };
        let package = kept(app, &release, key).await;
        let found = Found { release, package };
        self.keep(Some(found.clone()));
        self.plan(app, &found, background)
    }
    /// What the person is told about a newer version that is not on the phone yet.
    fn available(&self, runtime: &Runtime, release: &Release, background: bool) -> Value {
        let gave_up = self.gave_up();
        let mut next = step(
            automatic(runtime),
            true,
            gave_up.as_deref(),
            &release.version,
        );
        let mut message = match next {
            Step::Offer if gave_up.as_deref() == Some(release.version.as_str()) => GAVE_UP,
            Step::Offer => "An update is available. Installation requires your confirmation.",
            _ => "MoviBox is downloading this version.",
        };
        // Nobody asked for this download, so it waits for a network where data is not counted.
        if next == Step::Install && device::update_ways().map_or(true, |ways| ways.metered) {
            next = Step::Offer;
            message = "This version downloads by itself on Wi-Fi. Install it from here to use mobile data.";
        }
        json!({"state":"available","version":release.version,"currentVersion":CURRENT,"notes":release.notes,"checkedAt":now(),"step":next.name(),"background":background,"message":message})
    }
    /// Leaves a checked package with Android and says what happens to it next.
    fn ready(
        &self,
        app: &AppHandle,
        runtime: &Runtime,
        release: &Release,
        package: &Path,
        background: bool,
    ) -> Result<Value, String> {
        let data = app
            .path()
            .app_data_dir()
            .map_err(|_| "MoviBox's own storage is unavailable")?;
        let gave_up = self.gave_up();
        let wanted = step(
            automatic(runtime),
            true,
            gave_up.as_deref(),
            &release.version,
        ) == Step::Install;
        let waiting = device::stage_update(
            package,
            &release.version,
            &attempt_file(&data),
            &attempt_note(&release.version),
            wanted,
        )?;
        // Android can install this one by itself and only waits for the person's leave.
        let permission = wanted
            && !waiting
            && device::update_ways().is_ok_and(|ways| ways.unattended && !ways.allowed);
        let message = if waiting {
            "This version is downloaded and checked. Android installs it while the phone is not in use and nothing is downloading. Install it now to have it sooner."
        } else if gave_up.as_deref() == Some(release.version.as_str()) {
            GAVE_UP
        } else if permission {
            "This version is downloaded and checked. Android installs MoviBox's updates by itself once you allow it: it calls the switch \"Install unknown apps\". MoviBox uses it only for its own updates."
        } else if wanted {
            "This version is downloaded and checked. This version of Android asks before it installs an update: install it from here."
        } else {
            "This version is downloaded and checked. Install it from here."
        };
        let next = if waiting { Step::Install } else { Step::Offer };
        Ok(
            json!({"state":"ready","version":release.version,"currentVersion":CURRENT,"notes":release.notes,"checkedAt":now(),"step":next.name(),"background":background,"permission":permission,"message":message}),
        )
    }
    /// Downloads the package and checks it against the release's signature before it gets the
    /// name a package is installed from.
    async fn download(
        &self,
        app: &AppHandle,
        release: &Release,
        key: &'static str,
    ) -> Result<PathBuf, String> {
        let folder = packages(app)?;
        // Packages of versions that were never installed would pile up here.
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).map_err(|_| NOT_KEPT)?;
        let package = folder.join(package::file_name(release));
        let part = folder.join(format!("{}.part", package::file_name(release)));
        let downloading = |received: u64, total: Option<u64>| json!({"state":"downloading","version":release.version,"received":received,"total":total,"message":"Downloading the signed update…"});
        self.publish(app, downloading(0, None));
        let mut response = client(&release.url)?
            .get(release.url.clone())
            .send()
            .await
            .and_then(|response| response.error_for_status())
            .map_err(|_| NOT_FETCHED)?;
        let total = response.content_length();
        if total.is_some_and(|total| total > LARGEST) {
            return Err(UNREADABLE.into());
        }
        let mut file = tokio::fs::File::create(&part).await.map_err(|_| NOT_KEPT)?;
        let mut received = 0u64;
        let mut last = std::time::Instant::now();
        while let Some(piece) = response.chunk().await.map_err(|_| NOT_FETCHED)? {
            received += piece.len() as u64;
            if received > LARGEST {
                return Err(UNREADABLE.into());
            }
            file.write_all(&piece).await.map_err(|_| NOT_KEPT)?;
            if last.elapsed() >= Duration::from_millis(250) {
                self.publish(app, downloading(received, total));
                last = std::time::Instant::now();
            }
        }
        file.sync_all().await.map_err(|_| NOT_KEPT)?;
        drop(file);
        if let Err(refusal) = signed(&part, release, key).await {
            let _ = std::fs::remove_file(&part);
            return Err(refusal);
        }
        std::fs::rename(&part, &package).map_err(|_| NOT_KEPT)?;
        Ok(package)
    }
    /// Makes sure the package of the version found is on the phone, checked and left with
    /// Android. Returns the status that says so.
    async fn prepare(
        &self,
        app: &AppHandle,
        version: &str,
        background: bool,
    ) -> Result<Value, String> {
        let (_, key) = release_config()?;
        let runtime = app.state::<Runtime>().inner().clone();
        let found = self
            .found()
            .filter(|found| found.release.version == version)
            .ok_or("The available version changed. Review the update again.")?;
        let package = match found.package.filter(|package| package.is_file()) {
            Some(package) => package,
            None => {
                let package = self.download(app, &found.release, key).await?;
                // The new version reads the library this one leaves behind, so a copy is put
                // aside first, as before an update on a computer.
                let recovery = app
                    .path()
                    .app_data_dir()
                    .map_err(|_| "Recovery folder unavailable")?
                    .join("recovery");
                std::fs::create_dir_all(&recovery)
                    .map_err(|_| "Could not create pre-update recovery folder")?;
                runtime.export_backup(&recovery.join(format!(
                    "before-update-{}.movibox-backup",
                    uuid::Uuid::new_v4()
                )))?;
                prune_backups(&recovery);
                self.keep(Some(Found {
                    release: found.release.clone(),
                    package: Some(package.clone()),
                }));
                package
            }
        };
        self.ready(app, &runtime, &found.release, &package, background)
    }
    /// Fetches the version a check found, when it installs without asking.
    async fn fetch(&self, app: &AppHandle, version: &str) {
        let _operation = self.operation.lock().await;
        match self.prepare(app, version, true).await {
            Ok(status) => self.publish(app, status),
            Err(error) => self.publish(
                app,
                json!({"state":"error","version":version,"message":error}),
            ),
        }
    }
    /// Has Android install the version found by the last check, now. A successful install ends
    /// MoviBox, so this only ever returns why it did not happen.
    pub(crate) async fn install(
        &self,
        app: &AppHandle,
        runtime: &Runtime,
        version: &str,
        _automatic: bool,
    ) -> Result<Value, String> {
        let _operation = self
            .operation
            .try_lock()
            .map_err(|_| "An update operation is already running")?;
        self.installing.store(true, Ordering::SeqCst);
        let _installing = InstallationGuard(&self.installing);
        let stopped = async {
            let ready = self.prepare(app, version, false).await?;
            self.publish(app, json!({"state":"installing","version":version,"message":"Android is installing the update. MoviBox closes while it does; open it again afterwards."}));
            settle(runtime).await;
            tauri::async_runtime::spawn_blocking(device::install_update)
                .await
                .map_err(|_| "Android did not answer the request")??;
            // Android takes a moment, and asks first on older versions.
            for _ in 0..180 {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let refusal = device::update_refusal()?;
                match refusal.failure {
                    Some(failure) if refusal.cancelled => {
                        return Err(Stopped::Declined(failure, ready))
                    }
                    Some(failure) => return Err(Stopped::Failed(failure)),
                    None => {}
                }
            }
            device::clear_update();
            Err::<std::convert::Infallible, Stopped>(
                "Android did not install the update. Try again from here.".into(),
            )
        }
        .await;
        let stopped = match stopped {
            Err(stopped) => stopped,
            Ok(never) => match never {},
        };
        let data = app.path().app_data_dir();
        match stopped {
            Stopped::Declined(message, ready) => {
                if let Ok(folder) = &data {
                    forget_attempt(folder);
                }
                self.publish(app, ready);
                Err(message)
            }
            Stopped::Failed(message) => {
                // Android writes the note as it starts to install, so finding it means the
                // install itself failed.
                if data.is_ok_and(|folder| attempted(&folder).as_deref() == Some(version)) {
                    if let Ok(mut gave_up) = self.gave_up.lock() {
                        *gave_up = Some(version.into());
                    }
                }
                self.publish(
                    app,
                    json!({"state":"error","version":version,"message":message}),
                );
                Err(message)
            }
        }
    }
    /// Takes in how the last install that MoviBox started has ended.
    fn recall(&self, app: &AppHandle, folder: &Path) {
        match recall(folder, &app.package_info().version.to_string()) {
            Outcome::Installed(version) => {
                if let Ok(mut installed) = self.installed.lock() {
                    *installed = Some(version);
                }
                clear(app);
            }
            Outcome::GaveUp(version) => {
                if let Ok(mut gave_up) = self.gave_up.lock() {
                    *gave_up = Some(version);
                }
            }
            Outcome::Nothing => {}
        }
    }
}

pub(crate) fn start(app: AppHandle) {
    let updates = app.state::<Arc<Updates>>().inner().clone();
    if let Ok(folder) = app.path().app_data_dir() {
        updates.recall(&app, &folder);
    }
    if release_config().is_err() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        // Long enough for the first screen to be there and show what happens.
        tokio::time::sleep(Duration::from_secs(3)).await;
        let mut starting = true;
        let mut checked = 0;
        loop {
            // Android suspends MoviBox while it is out of sight and its timers with it, so a
            // day is measured by the clock and looked at every few minutes.
            let mut wait = Duration::from_secs(15 * 60);
            if now() - checked >= DAY {
                checked = now();
                let runtime = app.state::<Runtime>().inner().clone();
                if runtime
                    .prefs()
                    .is_ok_and(|prefs| prefs["autoCheckUpdates"] != false)
                    && updates.check(&app, Some(starting)).await.is_err()
                    && starting
                {
                    // A phone that has just woken may not be online yet.
                    checked = 0;
                    wait = Duration::from_secs(60);
                }
                starting = false;
            }
            tokio::time::sleep(wait).await;
        }
    });
}
