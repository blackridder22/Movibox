//! Fetches and installs an update on a computer, through Tauri's updater.
use super::{
    attempted, automatic, configuration, note_attempt, prune_backups, recall, rehearsal,
    release_config, settle, step, Outcome, Step, CURRENT,
};
use crate::moviebox::{now, Runtime};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub(crate) struct Updates {
    installing: AtomicBool,
    operation: tokio::sync::Mutex<()>,
    pending: Mutex<Option<Update>>,
    status: Mutex<Value>,
    /// The version this start of MoviBox arrived at through an update.
    installed: Mutex<Option<String>>,
    /// A version MoviBox started to install by itself and did not arrive at.
    gave_up: Mutex<Option<String>>,
}

struct InstallationGuard<'a>(&'a AtomicBool);
impl Drop for InstallationGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Updates {
    pub(crate) fn installing(&self) -> bool {
        self.installing.load(Ordering::SeqCst)
    }
    pub(crate) fn snapshot(&self) -> Value {
        #[cfg(target_os = "linux")]
        if std::env::var_os("APPIMAGE").is_none() {
            return json!({"state":"unsupported", "message":"This Linux package updates through its installer or package manager. In-app updates require AppImage."});
        }
        let mut value = self.status.lock().map(|v| v.clone()).unwrap_or_default();
        if value.is_null() {
            value = json!({"state":if release_config().is_ok(){"idle"}else{"unconfigured"},"currentVersion":CURRENT,"message":if release_config().is_ok(){"Ready to check for updates"}else{"This local build has no signed update feed configured."}});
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
    /// What the person is told about a newer version.
    fn found(&self, version: &str, next: &Step) -> &'static str {
        match next {
            Step::Install => "MoviBox is installing this version now.",
            Step::Announce => "This version installs the next time MoviBox starts. Install it now to have it sooner.",
            Step::Offer if self.gave_up().as_deref() == Some(version) => "MoviBox could not install this version by itself. Install it from here.",
            Step::Offer => "An update is available. Installation requires your confirmation.",
        }
    }
    /// `background` is set for a check MoviBox makes by itself, and says whether it is starting.
    pub(crate) async fn check(
        &self,
        app: &AppHandle,
        background: Option<bool>,
    ) -> Result<Value, String> {
        let _operation = self
            .operation
            .try_lock()
            .map_err(|_| "An update operation is already running")?;
        let (endpoint, key) = release_config()?;
        self.publish(
            app,
            json!({"state":"checking","message":"Checking for updates…"}),
        );
        let rehearsing = rehearsal(&endpoint);
        let result = async {
            let services = app.clone();
            let updater = app.updater_builder().endpoints(vec![endpoint]).map_err(|_| "Invalid update endpoint")?.pubkey(key).timeout(Duration::from_secs(30)).configure_client(move |client| client.https_only(!rehearsing)).on_before_exit(move || crate::shutdown_services(&services)).build().map_err(|_| "Could not initialize the updater")?;
            let mut update = updater.check().await.map_err(|_| "Could not check the update feed. Check your connection and try again.")?;
            if let Some(update) = &mut update {
                configuration(update.download_url.as_str(), key)?;
                update.timeout = Some(Duration::from_secs(600));
            }
            let status = if let Some(update) = &update {
                let next = step(automatic(app.state::<Runtime>().inner()), background.unwrap_or(false), self.gave_up().as_deref(), &update.version);
                json!({"state":"available","version":update.version,"currentVersion":CURRENT,"notes":update.body,"checkedAt":now(),"step":next.name(),"background":background.is_some(),"message":self.found(&update.version, &next)})
            } else { json!({"state":"current","currentVersion":CURRENT,"checkedAt":now(),"message":"MoviBox is up to date."}) };
            *self.pending.lock().map_err(|_| "Updater unavailable")? = update;
            Ok::<_, String>(status)
        }.await;
        match &result {
            Ok(status) => self.publish(app, status.clone()),
            Err(error) => self.publish(app, json!({"state":"error","message":error})),
        }
        result
    }
    /// Downloads, verifies and installs the version found by the last check, then restarts.
    /// `automatic` says MoviBox started this itself, which the interface shows differently.
    pub(crate) async fn install(
        &self,
        app: &AppHandle,
        runtime: &Runtime,
        version: &str,
        automatic: bool,
    ) -> Result<Value, String> {
        let _operation = self
            .operation
            .try_lock()
            .map_err(|_| "An update operation is already running")?;
        let update = self
            .pending
            .lock()
            .map_err(|_| "Updater unavailable")?
            .clone()
            .ok_or("Check for updates before installing")?;
        if update.version != version {
            return Err("The available version changed. Review the update again.".into());
        }
        self.installing.store(true, Ordering::SeqCst);
        let _installing = InstallationGuard(&self.installing);
        let data = app.path().app_data_dir();
        let result = async {
            let mut received = 0u64;
            let mut last = std::time::Instant::now();
            self.publish(app, json!({"state":"downloading","version":version,"automatic":automatic,"received":0,"message":"Downloading and verifying the signed update…"}));
            let bytes = update.download(|length, total| {
                received = received.saturating_add(length as u64);
                if last.elapsed() >= Duration::from_millis(250) {
                    self.publish(app, json!({"state":"downloading","version":version,"automatic":automatic,"received":received,"total":total,"message":"Downloading and verifying the signed update…"}));
                    last = std::time::Instant::now();
                }
            }, || {}).await.map_err(|_| "Update download or signature verification failed. Nothing was installed.")?;
            self.publish(app, json!({"state":"installing","version":version,"automatic":automatic,"message":"Installing verified update; MoviBox will restart…"}));
            settle(runtime).await;
            let data = data.as_ref().map_err(|_| "Recovery folder unavailable")?;
            let recovery = data.join("recovery");
            std::fs::create_dir_all(&recovery).map_err(|_| "Could not create pre-update recovery folder")?;
            runtime.export_backup(&recovery.join(format!("before-update-{}.movibox-backup",uuid::Uuid::new_v4())))?;
            prune_backups(&recovery);
            note_attempt(data, version)?;
            update.install(bytes).map_err(|_| "Could not install the update. Your recovery backup is retained.")?;
            app.restart();
            #[allow(unreachable_code)]
            Ok::<Value,String>(Value::Null)
        }.await;
        if let Err(error) = &result {
            // The note is written last, so finding it means the install itself failed.
            if data.is_ok_and(|folder| attempted(&folder).as_deref() == Some(version)) {
                if let Ok(mut gave_up) = self.gave_up.lock() {
                    *gave_up = Some(version.into());
                }
            }
            self.publish(
                app,
                json!({"state":"error","version":version,"automatic":automatic,"message":error}),
            );
        }
        result
    }
    /// Takes in how the last install that MoviBox started has ended.
    fn recall(&self, folder: &Path, current: &str) {
        match recall(folder, current) {
            Outcome::Installed(version) => {
                if let Ok(mut installed) = self.installed.lock() {
                    *installed = Some(version);
                }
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
        // The version the updater itself compares with the feed.
        updates.recall(&folder, &app.package_info().version.to_string());
    }
    if release_config().is_err() {
        return;
    }
    #[cfg(target_os = "linux")]
    if std::env::var_os("APPIMAGE").is_none() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        // Long enough for the window to be there and show what happens.
        tokio::time::sleep(Duration::from_secs(3)).await;
        let mut starting = true;
        loop {
            let runtime = app.state::<Runtime>().inner().clone();
            let mut wait = Duration::from_secs(24 * 60 * 60);
            if runtime
                .prefs()
                .is_ok_and(|prefs| prefs["autoCheckUpdates"] != false)
            {
                match updates.check(&app, Some(starting)).await {
                    Ok(status) => {
                        if status["step"] == Step::Install.name() {
                            let version = status["version"].as_str().unwrap_or_default();
                            let _ = updates.install(&app, &runtime, version, true).await;
                        }
                    }
                    // A computer that has just started may not be online yet.
                    Err(_) if starting => wait = Duration::from_secs(60),
                    Err(_) => {}
                }
            }
            starting = false;
            tokio::time::sleep(wait).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn updater_accepts_signed_bytes_and_rejects_tampering_before_install() {
        use axum::{routing::get, Json};
        use std::sync::atomic::{AtomicBool, Ordering};
        let tamper = Arc::new(AtomicBool::new(false));
        let changed = tamper.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        let download = format!("{root}/artifact");
        let bytes = include_bytes!("../../../../tests/fixtures/updater/sample.bin");
        let router=axum::Router::new().route("/latest.json",get(move || { let download=download.clone(); async move {
            Json(json!({"version":"99.0.0", "url":download,"signature":include_str!("../../../../tests/fixtures/updater/sample.bin.sig").trim()}))
        }})).route("/artifact",get(move || {let changed=changed.clone();async move {if changed.load(Ordering::SeqCst){b"tampered artifact".to_vec()}else{bytes.to_vec()}}}));
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        // The HTTP exception is confined to this loopback fixture, never a release configuration.
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({"pubkey":"", "dangerousInsecureTransportProtocol":true}),
        );
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let updater = app
            .updater_builder()
            .pubkey(include_str!("../../../../tests/fixtures/updater/public-key.txt").trim())
            .endpoints(vec![
                url::Url::parse(&format!("{root}/latest.json")).unwrap()
            ])
            .unwrap()
            .build()
            .unwrap();
        let update = updater.check().await.unwrap().unwrap();
        assert_eq!(update.download(|_, _| {}, || {}).await.unwrap(), bytes);
        tamper.store(true, Ordering::SeqCst);
        assert!(update.download(|_, _| {}, || {}).await.is_err());
        server.abort();
    }
}
