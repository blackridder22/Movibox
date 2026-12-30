//! The operating system's side: handing a notification over, and where its settings are.
use serde_json::{json, Value};
use tauri::AppHandle;

/// Hands a notification to the operating system. Tests record instead.
pub(crate) trait Sink: Send + Sync {
    /// Blocks until the system has taken or refused it; the error says why in plain words.
    fn send(&self, title: &str, body: &str, sound: bool) -> Result<(), String>;
}

pub(super) struct System {
    /// The identity the system files MoviBox's notifications under. Linux has no use for it.
    #[cfg_attr(all(unix, not(target_os = "macos")), allow(dead_code))]
    pub(super) identifier: String,
}

impl Sink for System {
    // Android plays the sound its own settings give MoviBox's notifications.
    #[cfg(target_os = "android")]
    fn send(&self, title: &str, body: &str, _sound: bool) -> Result<(), String> {
        crate::moviebox::device::notify(title, body)
    }

    #[cfg(not(target_os = "android"))]
    fn send(&self, title: &str, body: &str, sound: bool) -> Result<(), String> {
        let mut notification = notify_rust::Notification::new();
        notification.summary(title).body(body).auto_icon();
        #[cfg(target_os = "macos")]
        {
            // macOS shows a notification only for an application it knows. Asking once is the
            // only answer it gives; it never says whether a notification was shown.
            static KNOWN: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
            let known = *KNOWN.get_or_init(|| {
                let application = if tauri::is_dev() {
                    "com.apple.Terminal"
                } else {
                    &self.identifier
                };
                !matches!(
                    notify_rust::set_application(application),
                    Err(notify_rust::error::MacOsError::Application(
                        notify_rust::error::ApplicationError::CouldNotSet(_)
                    ))
                )
            });
            if !known {
                return Err("macOS does not know this copy of MoviBox, so it cannot show its notifications. Move MoviBox to the Applications folder and open it from there.".into());
            }
            if sound {
                notification.sound_name("NSUserNotificationDefaultSoundName");
            }
        }
        #[cfg(windows)]
        {
            // Windows only accepts the app's own identity from an installed copy.
            let folder = tauri::utils::platform::current_exe()
                .ok()
                .and_then(|exe| Some(exe.parent()?.display().to_string()))
                .unwrap_or_default();
            if !["\\target\\debug", "\\target\\release"]
                .iter()
                .any(|built| folder.ends_with(built))
            {
                notification.app_id(&self.identifier);
            }
            if sound {
                notification.sound_name("Default");
            }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        if sound {
            notification.sound_name("message-new-instant");
        }
        let refusal = if cfg!(windows) {
            "Windows refused the notification."
        } else {
            "No notification service answered on this desktop."
        };
        notification
            .show()
            .map(|_| ())
            .map_err(|_| refusal.to_string())
    }
}

/// The system, where its notification settings are, and what a test can find out.
pub(in crate::moviebox) fn status() -> Value {
    let (system, place, can_open, confirms) = if cfg!(target_os = "android") {
        (
            "Android",
            "Settings › Apps › MoviBox › Notifications",
            true,
            true,
        )
    } else if cfg!(target_os = "macos") {
        (
            "macOS",
            "System Settings › Notifications › MoviBox",
            true,
            false,
        )
    } else if cfg!(windows) {
        ("Windows", "Settings › System › Notifications", true, false)
    } else {
        (
            "your desktop",
            "your desktop's notification settings",
            false,
            true,
        )
    };
    json!({"system":system,"where":place,"canOpen":can_open,"confirms":confirms})
}

/// Opens the system's own notification settings, where it has an address for them.
#[cfg(target_os = "android")]
pub(in crate::moviebox) fn open_settings(_app: &AppHandle) -> Result<Value, String> {
    crate::moviebox::device::open_notification_settings().map(|_| Value::Null)
}

/// Opens the system's own notification settings, where it has an address for them.
#[cfg(not(target_os = "android"))]
pub(in crate::moviebox) fn open_settings(app: &AppHandle) -> Result<Value, String> {
    let address = if cfg!(target_os = "macos") {
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
    } else if cfg!(windows) {
        "ms-settings:notifications"
    } else {
        return Err("Open your desktop's notification settings to allow MoviBox.".into());
    };
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(address, None::<&str>)
        .map_err(|_| "Could not open the system's notification settings")?;
    Ok(Value::Null)
}
