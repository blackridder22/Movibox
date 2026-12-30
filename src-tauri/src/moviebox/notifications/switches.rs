//! The notification switches in Settings, and quiet hours.
use serde_json::{json, Value};

use crate::moviebox::strv;

/// What every switch reads as until the user changes it.
const SWITCHES: [(&str, bool); 7] = [
    ("notifications", true),
    ("notifyComplete", true),
    ("notifyError", true),
    ("notifyMatch", false),
    ("notifyStale", true),
    ("notifyTitles", true),
    ("notifySound", false),
];

/// Settings shows the stored preferences, so a switch nobody has touched must read the same
/// there as it does here.
pub(in crate::moviebox) fn fill_defaults(preferences: &mut Value) {
    if !preferences.is_object() {
        return;
    }
    for (key, default) in SWITCHES {
        if !preferences[key].is_boolean() {
            preferences[key] = json!(default);
        }
    }
    if !preferences["quietHours"].is_string() {
        preferences["quietHours"] = json!("Off");
    }
}

fn on(preferences: &Value, key: &str) -> bool {
    preferences[key].as_bool().unwrap_or_else(|| {
        SWITCHES
            .iter()
            .any(|(name, default)| *name == key && *default)
    })
}

pub(super) struct Switches {
    pub(super) enabled: bool,
    pub(super) complete: bool,
    pub(super) problems: bool,
    pub(super) found: bool,
    pub(super) stale: bool,
    pub(super) titles: bool,
    pub(super) sound: bool,
    /// Start and end of quiet hours, in minutes of the day.
    pub(super) quiet: Option<(u32, u32)>,
    pub(super) zone: chrono_tz::Tz,
}

impl Switches {
    pub(super) fn read(preferences: &Value) -> Self {
        Self {
            enabled: on(preferences, "notifications"),
            complete: on(preferences, "notifyComplete"),
            problems: on(preferences, "notifyError"),
            found: on(preferences, "notifyMatch"),
            stale: on(preferences, "notifyStale"),
            titles: on(preferences, "notifyTitles"),
            sound: on(preferences, "notifySound"),
            quiet: quiet_range(strv(preferences, "quietHours")),
            zone: strv(preferences, "timezone")
                .parse()
                .unwrap_or(chrono_tz::UTC),
        }
    }
    pub(super) fn allows(&self, kind: &str) -> bool {
        self.enabled
            && match kind {
                "ready" | "upgraded" => self.complete,
                "failed" | "attention" => self.problems,
                "found" => self.found,
                "stale" => self.stale,
                _ => false,
            }
    }
    /// When quiet hours end, if `now` is inside them.
    pub(super) fn quiet_until(&self, now: i64) -> Option<i64> {
        use chrono::{TimeZone, Timelike};
        let (from, to) = self.quiet?;
        let local = self.zone.timestamp_millis_opt(now).single()?;
        let minute = local.hour() * 60 + local.minute();
        let inside = if from < to {
            minute >= from && minute < to
        } else {
            minute >= from || minute < to
        };
        let left = i64::from((to + 1440 - minute) % 1440);
        inside.then(|| now - now.rem_euclid(60_000) + left * 60_000)
    }
}

/// Reads "22:00–08:00"; anything else, "Off" included, means no quiet hours.
pub(super) fn quiet_range(value: &str) -> Option<(u32, u32)> {
    let (from, to) = value.split_once(['–', '-'])?;
    let minutes = |text: &str| {
        let (hours, minutes) = text.trim().split_once(':')?;
        let (hours, minutes): (u32, u32) = (hours.parse().ok()?, minutes.parse().ok()?);
        (hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
    };
    let range = (minutes(from)?, minutes(to)?);
    (range.0 != range.1).then_some(range)
}
