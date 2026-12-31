//! What MoviBox needs from an Android phone and gets elsewhere on a desktop: a place for account
//! keys, a folder for videos, another app to play one, the system's notifications, and leave to
//! keep downloading while it is out of sight. `DevicePlugin.kt` in the Android project is the
//! other half.
use super::{strv, Runtime};
use crate::acquisition::AcquisitionState;
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use std::{
    any::Any,
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    AppHandle, Manager, Wry,
};

struct Device {
    app: AppHandle,
    plugin: PluginHandle<Wry>,
}

static DEVICE: OnceLock<Device> = OnceLock::new();

pub(crate) fn init() -> TauriPlugin<Wry> {
    Builder::new("device")
        .setup(|app, api| {
            let plugin = api.register_android_plugin("app.movibox", "DevicePlugin")?;
            let _ = DEVICE.set(Device {
                app: app.clone(),
                plugin,
            });
            // The keyring crate has no store of its own on Android and would keep keys in memory.
            keyring::set_default_credential_builder(Box::new(KeyVault));
            Ok(())
        })
        .build()
}

/// Asks the Android side for something. Its refusals are fixed sentences, never a stored value.
fn ask<T: DeserializeOwned>(command: &str, payload: Value) -> Result<T, String> {
    DEVICE
        .get()
        .ok_or("The Android side of MoviBox has not started")?
        .plugin
        .run_mobile_plugin(command, payload)
        .map_err(|error| match error {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(refusal) => refusal
                .message
                .unwrap_or_else(|| "Android refused the request".into()),
            _ => "Android did not answer the request".into(),
        })
}

struct KeyVault;

#[derive(Debug)]
struct VaultEntry {
    name: String,
}

#[derive(Deserialize)]
struct Stored {
    value: Option<String>,
}

#[derive(Deserialize)]
struct Removed {
    existed: bool,
}

fn vault_failure(message: String) -> keyring::Error {
    keyring::Error::PlatformFailure(message.into())
}

impl keyring::credential::CredentialBuilderApi for KeyVault {
    fn build(
        &self,
        _target: Option<&str>,
        service: &str,
        user: &str,
    ) -> keyring::Result<Box<keyring::credential::Credential>> {
        Ok(Box::new(VaultEntry {
            name: format!("{service}/{user}"),
        }))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

impl keyring::credential::CredentialApi for VaultEntry {
    fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
        let value = std::str::from_utf8(secret)
            .map_err(|_| keyring::Error::Invalid("secret".into(), "is not text".into()))?;
        ask::<Value>("secretSet", json!({"name": self.name, "value": value}))
            .map(|_| ())
            .map_err(vault_failure)
    }

    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        ask::<Stored>("secretGet", json!({"name": self.name}))
            .map_err(vault_failure)?
            .value
            .map(String::into_bytes)
            .ok_or(keyring::Error::NoEntry)
    }

    fn delete_credential(&self) -> keyring::Result<()> {
        ask::<Removed>("secretDelete", json!({"name": self.name}))
            .map_err(vault_failure)?
            .existed
            .then_some(())
            .ok_or(keyring::Error::NoEntry)
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

/// Where this phone keeps videos.
pub(crate) struct VideoPlace {
    /// In the phone's shared Movies folder, which other apps read and which outlasts MoviBox.
    /// Otherwise in MoviBox's own storage, which Android empties when MoviBox is uninstalled.
    pub(crate) shared: bool,
    /// Android has a switch that allows the shared folder.
    pub(crate) offered: bool,
    pub(crate) folder: PathBuf,
    /// The folder in MoviBox's own storage, where videos went while `shared` was off.
    pub(crate) own: PathBuf,
}

#[derive(Deserialize)]
struct Storage {
    offered: bool,
    allowed: bool,
    folder: PathBuf,
}

fn video_place() -> Result<VideoPlace, String> {
    let storage = ask::<Storage>("storage", json!({}))?;
    let own = DEVICE
        .get()
        .ok_or("The Android side of MoviBox has not started")?
        .app
        .path()
        .download_dir()
        .map_err(|_| "MoviBox's own storage is unavailable")?
        .join("MoviBox");
    Ok(VideoPlace {
        shared: storage.allowed,
        offered: storage.offered,
        folder: if storage.allowed {
            storage.folder
        } else {
            own.clone()
        },
        own,
    })
}

impl Runtime {
    /// Nobody chooses a folder on a phone: Android's permission decides between the two places.
    /// The saved setting follows it, so every page names the folder in use.
    pub(crate) fn video_place(&self) -> Result<VideoPlace, String> {
        let place = video_place()?;
        let mut preferences = self
            .get("settings", "preferences")?
            .ok_or("Settings missing")?;
        if Path::new(strv(&preferences, "folder")) != place.folder {
            preferences["folder"] = json!(place.folder);
            self.put("settings", "preferences", &preferences)?;
        }
        Ok(place)
    }
}

/// Opens the switch in Android's settings that allows the shared folder.
pub(crate) fn open_storage_settings() -> Result<(), String> {
    ask::<Value>("storageSettings", json!({})).map(|_| ())
}

/// Tells Android's media index that a file was written or removed. Left alone, gallery and
/// player apps would list a new video only after the phone's next scan of its storage.
pub(crate) fn index_file(path: &Path) {
    let path = path.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = ask::<Value>("indexFile", json!({"path": path}));
    });
}

/// Hands a downloaded file to whichever app on the phone plays it.
pub(crate) fn open_file(path: &Path) -> Result<(), String> {
    ask::<Value>("openFile", json!({"path": path})).map(|_| ())
}

/// A document the user chose with Android's picker. The picker names it by an address
/// (content://…) that only Android can open, while the rest of MoviBox works with files. So a
/// request that reads one gets a copy in the app's cache, and what a request writes goes to a
/// cache file first and into the document afterwards.
pub(crate) struct Picked {
    address: String,
    file: PathBuf,
    written: bool,
}

fn document(
    app: &AppHandle,
    address: &str,
    options: tauri_plugin_fs::OpenOptions,
) -> Result<std::fs::File, String> {
    use tauri_plugin_fs::{FilePath, FsExt};
    let address = url::Url::parse(address).map_err(|_| "Android gave no usable file")?;
    app.fs()
        .open(FilePath::Url(address), options)
        .map_err(|_| "Android did not open the chosen file".into())
}

/// Writes a document the user made with Android's "save as" picker.
pub(crate) fn write_document(
    app: &AppHandle,
    address: &str,
    contents: &[u8],
) -> Result<(), String> {
    let mut options = tauri_plugin_fs::OpenOptions::new();
    options.write(true).truncate(true);
    document(app, address, options)?
        .write_all(contents)
        .map_err(|_| "Could not write the chosen file".into())
}

impl Picked {
    /// Points a request at a file it can use, when it names a picked document.
    pub(crate) fn prepare(
        app: &AppHandle,
        action: &str,
        input: &mut Value,
    ) -> Result<Option<Self>, String> {
        let written = match action {
            "backup.preview" | "backup.restore" | "subtitles.import" => false,
            "backup.export" => true,
            _ => return Ok(None),
        };
        let Some(address) = input["path"]
            .as_str()
            .filter(|path| path.starts_with("content://"))
            .map(str::to_owned)
        else {
            return Ok(None);
        };
        // The document's own name carries the extension that says what kind of file it is.
        let name = app
            .path()
            .file_name(&address)
            .and_then(|name| Some(Path::new(&name).file_name()?.to_string_lossy().into_owned()))
            .unwrap_or_else(|| "document".into());
        // The app's own cache, which no other app can read. Tauri's plain cache folder is on
        // the phone's shared storage.
        let folder = app
            .path()
            .app_cache_dir()
            .map_err(|_| "MoviBox's cache folder is unavailable")?
            .join("picked");
        std::fs::create_dir_all(&folder).map_err(|_| "Could not prepare the chosen file")?;
        let file = folder.join(name);
        if !written {
            let mut options = tauri_plugin_fs::OpenOptions::new();
            options.read(true);
            let mut source = document(app, &address, options)?;
            let mut copy =
                std::fs::File::create(&file).map_err(|_| "Could not prepare the chosen file")?;
            std::io::copy(&mut source, &mut copy).map_err(|_| "Could not read the chosen file")?;
        }
        input["path"] = json!(file);
        Ok(Some(Self {
            address,
            file,
            written,
        }))
    }

    /// Hands what the request wrote to the document, and clears the cache file either way.
    pub(crate) fn finish(
        self,
        app: &AppHandle,
        result: Result<Value, String>,
    ) -> Result<Value, String> {
        let result = result.and_then(|value| {
            if self.written {
                let contents =
                    std::fs::read(&self.file).map_err(|_| "Could not read what was saved")?;
                write_document(app, &self.address, &contents)?;
            }
            Ok(value)
        });
        let _ = std::fs::remove_file(&self.file);
        result
    }
}

/// Shows a notification, asking Android for permission the first time.
pub(crate) fn notify(title: &str, body: &str) -> Result<(), String> {
    use tauri_plugin_notification::{NotificationExt, PermissionState};
    const REFUSED: &str = "Android is not letting MoviBox show notifications. Allow them in Settings › Apps › MoviBox › Notifications.";
    let device = DEVICE
        .get()
        .ok_or("The Android side of MoviBox has not started")?;
    let notifications = device.app.notification();
    let allowed = match notifications.permission_state() {
        Ok(PermissionState::Granted) => true,
        Ok(PermissionState::Denied) | Err(_) => false,
        Ok(_) => matches!(
            notifications.request_permission(),
            Ok(PermissionState::Granted)
        ),
    };
    if !allowed {
        return Err(REFUSED.into());
    }
    // Without the long form, Android's expanded notification shows the title alone.
    notifications
        .builder()
        .title(title)
        .body(body)
        .large_body(body)
        .icon("ic_stat_movibox")
        .auto_cancel()
        .show()
        .map_err(|_| "Android refused the notification.".to_string())
}

/// What this phone allows an update.
#[derive(Deserialize)]
pub(crate) struct UpdateWays {
    /// Data on the network in use is counted or paid for.
    pub(crate) metered: bool,
    /// This version of Android installs an app's own update without a tap.
    pub(crate) unattended: bool,
    /// The person has turned on Android's "Install unknown apps" switch for MoviBox, without
    /// which Android asks before every update.
    pub(crate) allowed: bool,
}

pub(crate) fn update_ways() -> Result<UpdateWays, String> {
    ask("updateWays", json!({}))
}

/// Opens that switch in Android's settings.
pub(crate) fn open_update_settings() -> Result<(), String> {
    ask::<Value>("updateAllow", json!({})).map(|_| ())
}

#[derive(Deserialize)]
struct Staged {
    waiting: bool,
}

/// Leaves a package with Android: MoviBox has checked its signature, Android installs it.
/// `note` and `text` are the note Android writes the moment it starts to install. With
/// `unattended`, Android installs the package by itself once the phone is not in use; the
/// answer says whether it will, which `UpdateWays` explains when it will not.
pub(crate) fn stage_update(
    package: &Path,
    version: &str,
    note: &Path,
    text: &str,
    unattended: bool,
) -> Result<bool, String> {
    ask::<Staged>(
        "updateStage",
        json!({"path": package, "version": version, "note": note, "text": text, "unattended": unattended}),
    )
    .map(|staged| staged.waiting)
}

/// Takes back the package left with Android.
pub(crate) fn clear_update() {
    let _ = ask::<Value>("updateClear", json!({}));
}

/// Has Android install the package left with it, now. It answers once it holds the package; an
/// install that succeeds ends MoviBox.
pub(crate) fn install_update() -> Result<(), String> {
    ask::<Value>("updateInstall", json!({})).map(|_| ())
}

/// Why Android did not install the package, read once.
#[derive(Deserialize)]
pub(crate) struct UpdateRefusal {
    pub(crate) failure: Option<String>,
    /// The person said no to Android's question.
    pub(crate) cancelled: bool,
}

pub(crate) fn update_refusal() -> Result<UpdateRefusal, String> {
    ask("updateResult", json!({}))
}

/// The interface reports its theme under this name on every system. A phone has no Dock icon
/// to recolour; there the icons in the status bar follow the theme.
#[tauri::command]
pub(crate) async fn moviebox_set_icon_theme(theme: String) -> Result<(), String> {
    ask::<Value>("systemBars", json!({"light": theme == "light"})).map(|_| ())
}

/// Moves MoviBox to the background without stopping it.
pub(crate) fn leave() -> Result<(), String> {
    ask::<Value>("leave", json!({})).map(|_| ())
}

pub(crate) fn open_notification_settings() -> Result<(), String> {
    ask::<Value>("notificationSettings", json!({})).map(|_| ())
}

/// Asks for leave to show notifications when a download starts, which is while MoviBox is on
/// screen. Left until the download finishes, Android would have nowhere to put the question:
/// MoviBox is usually out of sight by then, and the notification saying so would be lost.
fn offer_notifications() {
    use tauri_plugin_notification::{NotificationExt, PermissionState};
    let Some(device) = DEVICE.get() else {
        return;
    };
    let notifications = device.app.notification();
    // Only when Android has never asked: a person who said no is not asked at every download.
    if matches!(
        notifications.permission_state(),
        Ok(PermissionState::Prompt)
    ) {
        let _ = notifications.request_permission();
    }
}

/// What MoviBox sets going on a phone when it starts.
pub(crate) fn start(runtime: &Runtime, app: AppHandle) {
    // Android's permission can change while MoviBox is closed.
    let settings = runtime.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = settings.video_place();
    });
    keep_downloading(app);
}

/// Android suspends an app that is out of sight within seconds. While something is downloading,
/// the Android side holds a foreground service, which keeps MoviBox running with the screen off.
fn keep_downloading(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut shown = 0;
        loop {
            let running = app
                .try_state::<AcquisitionState>()
                .map_or(0, |acquisition| acquisition.tasks_running());
            if running != shown {
                let text = match running {
                    0 => String::new(),
                    1 => "1 download in progress".into(),
                    many => format!("{many} downloads in progress"),
                };
                // Android may refuse to start the service while MoviBox is out of sight, so the
                // count only counts as shown once Android has taken it.
                if ask::<Value>("transfers", json!({"active": running > 0, "text": text})).is_ok() {
                    if shown == 0 {
                        tauri::async_runtime::spawn_blocking(offer_notifications);
                    }
                    shown = running;
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}
