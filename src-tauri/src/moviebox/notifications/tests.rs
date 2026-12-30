use super::switches::quiet_range;
use super::*;
use crate::moviebox::tests::test_runtime;
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// Stands in for the operating system: keeps what was sent, and can refuse.
#[derive(Default)]
pub(super) struct Recorder {
    sent: Mutex<Vec<(String, String, bool)>>,
    refuse: AtomicBool,
}

impl Sink for Recorder {
    fn send(&self, title: &str, body: &str, sound: bool) -> Result<(), String> {
        if self.refuse.load(Ordering::Relaxed) {
            return Err("The system said no.".into());
        }
        self.sent
            .lock()
            .unwrap()
            .push((title.into(), body.into(), sound));
        Ok(())
    }
}

impl Center {
    pub(in crate::moviebox) fn recording() -> Self {
        let sent = Arc::<Recorder>::default();
        Self {
            sink: sent.clone(),
            gate: Arc::default(),
            cache: Arc::default(),
            due: Arc::default(),
            timer: Arc::default(),
            background: false,
            sent,
        }
    }
}

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;

/// 23:00 UTC, inside both quiet-hours choices.
fn night() -> i64 {
    use chrono::TimeZone;
    chrono::Utc
        .with_ymd_and_hms(2026, 1, 10, 23, 0, 0)
        .unwrap()
        .timestamp_millis()
}

fn runtime(preferences: Value) -> Runtime {
    let runtime = test_runtime(Path::new(":memory:"));
    runtime
        .put("settings", "preferences", &preferences)
        .unwrap();
    runtime
}

fn sent(runtime: &Runtime) -> Vec<(String, String)> {
    let sent = runtime.notifications.sent.sent.lock().unwrap();
    sent.iter()
        .map(|(title, body, _)| (title.clone(), body.clone()))
        .collect()
}

fn listed(runtime: &Runtime) -> Vec<(String, String)> {
    list(runtime)
        .unwrap()
        .iter()
        .map(|item| (strv(item, "title").into(), strv(item, "body").into()))
        .collect()
}

fn pair(title: &str, body: &str) -> (String, String) {
    (title.into(), body.into())
}

fn movie(id: &str, status: &str) -> AcquisitionJob {
    AcquisitionJob {
        id: id.into(),
        media_id: "tt1160419".into(),
        media_type: "movie".into(),
        title: "Dune (2021)".into(),
        subtitle: None,
        poster: None,
        season: None,
        episode: None,
        stream_label: Some("2160p WEB-DL".into()),
        provider: Some("TorBox".into()),
        info_hash: None,
        file_index: None,
        source_context: json!({"moviebox":true,"media":{"title":"Dune"}}),
        url: String::new(),
        headers: Default::default(),
        path: "/library/Movies/Dune (2021)/Dune (2021).mkv".into(),
        status: status.into(),
        received_bytes: 0,
        total_bytes: None,
        error: None,
        attempt: 1,
        scheduled_at: None,
        created_at: 0,
        updated_at: 0,
        completed_at: None,
    }
}

fn episode(number: i32, status: &str) -> AcquisitionJob {
    let mut job = movie(&format!("episode-{number}"), status);
    job.media_id = "tt11280740".into();
    job.media_type = "series".into();
    job.title = format!("Severance S02E{number:02}.mkv");
    job.season = Some(2);
    job.episode = Some(number);
    job.source_context = json!({"moviebox":true,"bundleId":"bundle-1","episodes":[number],"media":{"title":"Severance"}});
    job
}

fn part(kind: &str, group: &str) -> Part {
    let (title, body) = match kind {
        "ready" => ("Ready to watch", "Dune is in your library."),
        "failed" => ("Download failed", "Dune: Transfer failed."),
        "found" => ("Found, downloading", "Dune: Download started."),
        "attention" => ("Monitor needs attention", "Dune: Add a source."),
        _ => ("Still searching", "Dune: Nothing found for 7 days."),
    };
    Part {
        kind: kind.into(),
        title: title.into(),
        body: body.into(),
        private: format!("private {kind}"),
        group: group.into(),
        target: json!({"page":"library","id":group}),
    }
}

fn rule(code: &str, outcome: Value) -> Value {
    json!({"id":"rule-1","mediaId":"tt1160419","name":"Dune","resultCode":code,"result":"","outcome":outcome})
}

#[test]
fn a_switch_nobody_touched_reads_as_settings_shows_it() {
    let mut shown = json!({"notifyComplete":false,"quietHours":"23:00–07:00"});
    fill_defaults(&mut shown);
    assert_eq!(
        shown,
        json!({"notifications":true,"notifyComplete":false,"notifyError":true,"notifyMatch":false,
            "notifyStale":true,"notifyTitles":true,"notifySound":false,"quietHours":"23:00–07:00"})
    );
    for (stored, kind, allowed) in [
        (json!({}), "ready", true),
        (json!({}), "upgraded", true),
        (json!({}), "failed", true),
        (json!({}), "attention", true),
        (json!({}), "stale", true),
        (json!({}), "found", false),
        (json!({"notifyMatch":true}), "found", true),
        (json!({"notifyComplete":false}), "ready", false),
        (json!({"notifyComplete":false}), "failed", true),
        (json!({"notifications":false}), "failed", false),
    ] {
        let mut shown = stored.clone();
        fill_defaults(&mut shown);
        let switches = Switches::read(&stored);
        assert_eq!(switches.allows(kind), allowed, "{stored} {kind}");
        // The native side and the Settings screen read the same stored document.
        assert_eq!(Switches::read(&shown).allows(kind), allowed);
    }
}

#[test]
fn quiet_hours_know_when_they_end() {
    assert_eq!(quiet_range("22:00–08:00"), Some((1320, 480)));
    assert_eq!(quiet_range("23:00–07:00"), Some((1380, 420)));
    assert_eq!(quiet_range("Off"), None);
    assert_eq!(quiet_range(""), None);
    let switches =
        |zone: &str| Switches::read(&json!({"quietHours":"22:00–08:00","timezone":zone}));
    assert_eq!(
        switches("UTC").quiet_until(night()),
        Some(night() + 9 * HOUR)
    );
    assert_eq!(
        switches("UTC").quiet_until(night() + 8 * HOUR + 59 * MINUTE + 30_000),
        Some(night() + 9 * HOUR)
    );
    assert_eq!(switches("UTC").quiet_until(night() + 9 * HOUR), None);
    assert_eq!(switches("UTC").quiet_until(night() - 2 * HOUR), None);
    // 23:00 UTC is 15:00 in Los Angeles: the user's own clock decides.
    assert_eq!(switches("America/Los_Angeles").quiet_until(night()), None);
    assert_eq!(
        Switches::read(&json!({"quietHours":"Off"})).quiet_until(night()),
        None
    );
}

#[test]
fn a_finished_or_failed_download_says_what_and_why() {
    let ready = download_part(&movie("job-1", "done"), &[], "Dune").unwrap();
    assert_eq!(
        (
            ready.kind.as_str(),
            ready.title.as_str(),
            ready.body.as_str()
        ),
        ("ready", "Ready to watch", "Dune is in your library.")
    );
    assert_eq!(ready.target, json!({"page":"library","id":"job-1"}));
    assert_eq!(ready.private, "A download is in your library.");

    let mut job = movie("job-1", "error");
    job.error = Some("Source returned a document instead of a video".into());
    let failed = download_part(&job, &[], "Dune").unwrap();
    assert_eq!(
        (
            failed.kind.as_str(),
            failed.title.as_str(),
            failed.body.as_str()
        ),
        (
            "failed",
            "Download failed",
            "Dune: Source returned a document instead of a video."
        )
    );
    assert_eq!(failed.target, json!({"page":"downloads","id":"job-1"}));
    assert!(!failed.private.contains("Dune"));

    for (error, body) in [
        (None, "Dune: Transfer failed."),
        (
            Some("error sending request for url (https://host.example/file?token=abc)"),
            "Dune: Transfer failed. Open Downloads to see why.",
        ),
        (
            Some("Could not write /Users/someone/Movies/Dune.mkv"),
            "Dune: Transfer failed. Open Downloads to see why.",
        ),
        (
            Some("Could not write C:\\Users\\someone\\Dune.mkv"),
            "Dune: Transfer failed. Open Downloads to see why.",
        ),
    ] {
        job.error = error.map(String::from);
        assert_eq!(download_part(&job, &[], "Dune").unwrap().body, body);
    }

    // A download that is still running, paused or canceled says nothing.
    for status in ["downloading", "paused", "queued", "canceled", "preparing"] {
        assert_eq!(download_part(&movie("job-1", status), &[], "Dune"), None);
    }
}

#[test]
fn one_episode_is_named_and_a_file_name_never_is() {
    let mut job = episode(5, "done");
    job.source_context["bundleId"] = Value::Null;
    let ready = download_part(&job, &[], "Severance").unwrap();
    assert_eq!(ready.body, "Severance S02E05 is in your library.");

    let runtime = runtime(json!({}));
    assert_eq!(title_of(&runtime, &job), "Severance");
    job.source_context = json!({});
    assert_eq!(title_of(&runtime, &job), "Severance S02E05");
    runtime
        .put("media", "tt11280740", &json!({"title":"Severance"}))
        .unwrap();
    assert_eq!(title_of(&runtime, &job), "Severance");
}

#[test]
fn a_batch_speaks_once_when_its_last_file_ends() {
    let jobs = [
        episode(1, "done"),
        episode(2, "downloading"),
        episode(3, "queued"),
        episode(4, "canceled"),
    ];
    assert_eq!(download_part(&jobs[0], &jobs, "Severance"), None);

    let jobs = [
        episode(1, "done"),
        episode(2, "done"),
        episode(3, "done"),
        episode(4, "canceled"),
    ];
    let ready = download_part(&jobs[2], &jobs, "Severance").unwrap();
    assert_eq!(
        (ready.title.as_str(), ready.body.as_str()),
        (
            "Ready to watch",
            "Severance · Season 2 is in your library · 3 episodes"
        )
    );
    assert_eq!(ready.private, "3 episodes are in your library.");
    assert_eq!(ready.group, "bundle-1");
    assert_eq!(ready.target, json!({"page":"library","id":"episode-3"}));

    // The caller's copy of the job is the current one, whatever the list still says.
    let stale = [episode(1, "done"), episode(2, "downloading")];
    assert!(download_part(&episode(2, "done"), &stale, "Severance").is_some());

    // A file that holds several episodes counts each of them.
    let mut pack = episode(1, "done");
    pack.source_context["episodes"] = json!([1, 2, 3, 4]);
    let both = [pack, episode(5, "done")];
    assert_eq!(
        download_part(&both[1], &both, "Severance").unwrap().body,
        "Severance · Season 2 is in your library · 5 episodes"
    );
}

#[test]
fn a_batch_with_a_failure_asks_for_attention_instead() {
    let mut broken = episode(2, "error");
    broken.error = Some("File exceeds the configured size limit".into());
    let jobs = [episode(1, "done"), broken, episode(3, "done")];
    let failed = download_part(&jobs[2], &jobs, "Severance").unwrap();
    assert_eq!(
        (
            failed.kind.as_str(),
            failed.title.as_str(),
            failed.body.as_str()
        ),
        (
            "failed",
            "Download failed",
            "Severance · Season 2: 1 of 3 episodes failed. File exceeds the configured size limit."
        )
    );
    assert_eq!(failed.target, json!({"page":"downloads","id":"episode-2"}));
    assert_eq!(failed.private, "1 of 3 episodes failed.");
}

#[test]
fn a_finished_upgrade_says_it_replaced_the_older_copy() {
    let mut job = movie("job-1", "done");
    job.source_context["upgrade"] = json!({"files":["old-file"]});
    let upgraded = download_part(&job, &[], "Dune").unwrap();
    assert_eq!(
        (
            upgraded.kind.as_str(),
            upgraded.title.as_str(),
            upgraded.body.as_str()
        ),
        (
            "upgraded",
            "Upgrade ready",
            "Dune: the 4K copy replaced the older one in your library."
        )
    );
    // With nothing to replace it is an ordinary finished download.
    job.source_context["upgrade"] = json!({"files":[]});
    assert_eq!(download_part(&job, &[], "Dune").unwrap().kind, "ready");
    // A failed upgrade is a failed download.
    job.status = "error".into();
    assert_eq!(download_part(&job, &[], "Dune").unwrap().kind, "failed");
}

#[test]
fn a_monitor_asks_for_the_user_only_when_it_changes_into_trouble() {
    let fine = rule("uptodate", json!({}));
    for code in ["needs_provider", "needs_source", "failed"] {
        let part = monitor_part(&fine, &rule(code, json!({})), false).unwrap();
        assert_eq!(
            (part.kind.as_str(), part.title.as_str()),
            ("attention", "Monitor needs attention")
        );
        assert_eq!(part.target, json!({"page":"monitoring","id":"rule-1"}));
        // Every later check that finds it still there stays silent.
        assert_eq!(
            monitor_part(&rule(code, json!({})), &rule(code, json!({})), false),
            None
        );
    }
    // Moving from one kind of trouble to another needs a different fix, so it speaks again.
    assert!(monitor_part(
        &rule("needs_provider", json!({})),
        &rule("needs_source", json!({})),
        false
    )
    .is_some());
    // A failed download was already reported by the download itself.
    assert_eq!(
        monitor_part(&fine, &rule("failed", json!({"failed":1})), false),
        None
    );
    for code in [
        "downloading",
        "searching",
        "uptodate",
        "watched",
        "done",
        "paused",
        "ready",
        "",
    ] {
        assert_eq!(monitor_part(&fine, &rule(code, json!({})), false), None);
    }
}

#[test]
fn a_monitor_uses_the_sentence_the_monitoring_screen_shows() {
    let fine = rule("uptodate", json!({}));
    let mut after = rule("needs_provider", json!({}));
    assert_eq!(
        monitor_part(&fine, &after, false).unwrap().body,
        "Dune: Connect your debrid account in Settings so MoviBox can keep checking."
    );
    after["result"] = json!("Reconnect TorBox to keep checking");
    assert_eq!(
        monitor_part(&fine, &after, false).unwrap().body,
        "Dune: Reconnect TorBox to keep checking."
    );
    // A sentence with an address in it never leaves the app.
    after["result"] = json!("GET https://indexer.example/api?apikey=secret failed");
    assert_eq!(
        monitor_part(&fine, &after, false).unwrap().body,
        "Dune: Connect your debrid account in Settings so MoviBox can keep checking."
    );
    assert_eq!(
        monitor_part(&fine, &rule("needs_source", json!({})), false)
            .unwrap()
            .body,
        "Dune: Add a source in Settings so MoviBox can search."
    );
    assert_eq!(
        monitor_part(
            &fine,
            &rule(
                "failed",
                json!({"failed":0,"reason":"the source search timed out"})
            ),
            false
        )
        .unwrap()
        .body,
        "Dune: The source search timed out."
    );
}

#[test]
fn a_monitor_reports_what_it_found_and_a_week_without_anything() {
    let fine = rule("uptodate", json!({}));
    let found = monitor_part(&fine, &rule("found", json!({"found":3})), false).unwrap();
    assert_eq!(
        (
            found.kind.as_str(),
            found.title.as_str(),
            found.body.as_str()
        ),
        ("found", "Found, downloading", "Dune: 3 downloads started.")
    );
    // Each check that starts downloads is news, even right after another one.
    let again = monitor_part(
        &rule("found", json!({})),
        &rule("found", json!({"found":1})),
        false,
    );
    assert_eq!(again.unwrap().body, "Dune: Download started.");

    let searching = rule(
        "searching",
        json!({"reason":"12 releases were in another language"}),
    );
    assert_eq!(monitor_part(&fine, &searching, false), None);
    let stale = monitor_part(&searching, &searching, true).unwrap();
    assert_eq!(
        (
            stale.kind.as_str(),
            stale.title.as_str(),
            stale.body.as_str()
        ),
        (
            "stale",
            "Still searching",
            "Dune: Nothing found for 7 days. 12 releases were in another language."
        )
    );
    assert_eq!(
        monitor_part(&fine, &rule("searching", json!({})), true)
            .unwrap()
            .body,
        "Dune: Nothing found for 7 days. Lower the quality in the monitor or keep waiting."
    );
}

#[test]
fn a_week_of_searching_is_mentioned_once_a_week() {
    let runtime = runtime(json!({}));
    let center = &runtime.notifications;
    let day = 24 * HOUR;
    let week = |code: &str, at: i64| {
        center
            .searching_for_a_week(&runtime, "rule-1", code, at)
            .unwrap()
    };
    assert!(!week("searching", 0));
    assert!(!week("searching", 6 * day));
    assert!(week("searching", 7 * day));
    assert!(!week("searching", 8 * day));
    assert!(!week("searching", 13 * day));
    assert!(week("searching", 14 * day));
    // Anything else ends the wait, and the count starts again.
    assert!(!week("downloading", 15 * day));
    assert_eq!(runtime.get("notification-monitor", "rule-1").unwrap(), None);
    assert!(!week("searching", 16 * day));
    assert!(!week("searching", 22 * day));
    assert!(week("searching", 23 * day));
}

#[test]
fn a_checked_monitor_reaches_the_list_and_the_system() {
    let runtime = runtime(json!({"notifyMatch":true}));
    let center = &runtime.notifications;
    let fine = rule("uptodate", json!({}));
    let check = |before: &Value, after: &Value, at: i64| {
        center.monitor_checked(&runtime, before, after, at).unwrap()
    };
    assert!(!check(&fine, &fine, 0));
    assert!(check(&fine, &rule("needs_source", json!({})), 0));
    assert!(!check(
        &rule("needs_source", json!({})),
        &rule("needs_source", json!({})),
        HOUR
    ));
    assert!(check(
        &rule("needs_source", json!({})),
        &rule("found", json!({"found":1})),
        2 * HOUR
    ));
    let searching = rule("searching", json!({}));
    assert!(!check(&fine, &searching, 3 * HOUR));
    assert!(check(&searching, &searching, 3 * HOUR + WEEK_MS));
    center.settle(&runtime, 4 * HOUR + WEEK_MS).unwrap();
    assert_eq!(
        sent(&runtime),
        [
            pair(
                "Monitor needs attention",
                "Dune: Add a source in Settings so MoviBox can search."
            ),
            pair("Found, downloading", "Dune: Download started."),
            pair(
                "Still searching",
                "Dune: Nothing found for 7 days. Lower the quality in the monitor or keep waiting."
            ),
        ]
    );
    assert_eq!(listed(&runtime).len(), 3);
    // A rule without an id is not a saved monitor.
    assert!(!check(&fine, &json!({"resultCode":"found"}), 0));
}

#[test]
fn text_for_one_title_merges_by_what_matters_most() {
    assert_eq!(compose("Dune", &[]), None);
    assert_eq!(
        compose("Dune", &[part("ready", "a")]),
        Some(part("ready", "a"))
    );
    // The same thing reported twice is said once.
    assert_eq!(
        compose("Dune", &[part("ready", "a"), part("ready", "a")]),
        Some(part("ready", "a"))
    );
    // "Found, downloading" is old news once the download has ended.
    assert_eq!(
        compose("Dune", &[part("found", "rule"), part("ready", "a")]),
        Some(part("ready", "a"))
    );
    let mixed = compose(
        "Severance",
        &[part("ready", "a"), part("ready", "b"), part("failed", "c")],
    )
    .unwrap();
    assert_eq!(
        (
            mixed.kind.as_str(),
            mixed.title.as_str(),
            mixed.body.as_str()
        ),
        (
            "failed",
            "Download failed",
            "Severance: 2 downloads ready, 1 download failed."
        )
    );
    assert_eq!(mixed.private, "2 downloads ready, 1 download failed.");
    assert_eq!(mixed.target, json!({"page":"library","id":"c"}));
    let troubled = compose("Dune", &[part("stale", "rule"), part("attention", "rule")]).unwrap();
    assert_eq!(
        troubled.body,
        "Dune: a monitor needs attention, a monitor is still searching."
    );
    assert_eq!(troubled.title, "Monitor needs attention");
}

#[test]
fn events_for_one_title_within_thirty_seconds_leave_as_one() {
    let runtime = runtime(json!({"notifyMatch":true}));
    let center = &runtime.notifications;
    center
        .record(&runtime, 1_000, "dune", "Dune", part("found", "rule"))
        .unwrap();
    assert_eq!(
        listed(&runtime),
        [pair("Found, downloading", "Dune: Download started.")]
    );
    center
        .record(&runtime, 21_000, "dune", "Dune", part("ready", "job"))
        .unwrap();
    // Another title keeps its own notification.
    center
        .record(
            &runtime,
            22_000,
            "arrival",
            "Arrival",
            part("failed", "job-2"),
        )
        .unwrap();
    assert_eq!(
        listed(&runtime),
        [
            pair("Ready to watch", "Dune is in your library."),
            pair("Download failed", "Dune: Transfer failed."),
        ]
    );
    assert_eq!(center.due.load(Ordering::Relaxed), 31_000);

    // Nothing leaves before the window closes.
    center.settle(&runtime, 30_999).unwrap();
    assert_eq!(sent(&runtime), []);
    center.settle(&runtime, 31_000).unwrap();
    assert_eq!(
        sent(&runtime),
        [pair("Ready to watch", "Dune is in your library.")]
    );
    assert_eq!(center.due.load(Ordering::Relaxed), 52_000);
    center.settle(&runtime, 52_000).unwrap();
    assert_eq!(sent(&runtime).len(), 2);
    assert_eq!(center.due.load(Ordering::Relaxed), 0);
    // Settling again sends nothing twice.
    center.settle(&runtime, 90_000).unwrap();
    assert_eq!(sent(&runtime).len(), 2);

    // The same title a minute later is new.
    center
        .record(&runtime, 100_000, "dune", "Dune", part("failed", "job"))
        .unwrap();
    assert_eq!(listed(&runtime).len(), 3);
    let items = list(&runtime).unwrap();
    assert!(items.iter().all(|item| item["read"] == false));
    assert_eq!(items[0]["target"], json!({"page":"library","id":"job"}));
    assert_eq!(items[0]["at"], 21_000);
    assert_eq!(items[0]["kind"], "ready");
}

#[test]
fn switches_decide_what_reaches_the_system_and_never_the_list() {
    let quiet = runtime(json!({"notifications":false}));
    quiet
        .notifications
        .record(&quiet, 0, "dune", "Dune", part("ready", "job"))
        .unwrap();
    quiet.notifications.settle(&quiet, HOUR).unwrap();
    assert_eq!(sent(&quiet), []);
    assert_eq!(listed(&quiet).len(), 1);

    // "Found" is off until the user turns it on; what it merged with still leaves.
    let runtime = runtime(json!({"notifyComplete":false,"notifySound":true}));
    let center = &runtime.notifications;
    for (subject, kind) in [
        ("dune", "found"),
        ("arrival", "ready"),
        ("arrival", "failed"),
    ] {
        center
            .record(&runtime, 0, subject, "Title", part(kind, subject))
            .unwrap();
    }
    center.settle(&runtime, HOUR).unwrap();
    assert_eq!(
        *runtime.notifications.sent.sent.lock().unwrap(),
        [(
            "Download failed".into(),
            "Dune: Transfer failed.".into(),
            true
        )]
    );
    assert_eq!(
        listed(&runtime),
        [
            pair("Found, downloading", "Dune: Download started."),
            pair(
                "Download failed",
                "Title: 1 download ready, 1 download failed."
            ),
        ]
    );
}

#[test]
fn titles_stay_out_of_system_notifications_when_asked() {
    let runtime = runtime(json!({"notifyTitles":false}));
    let center = &runtime.notifications;
    let ready = download_part(&movie("job-1", "done"), &[], "Dune").unwrap();
    center.record(&runtime, 0, "dune", "Dune", ready).unwrap();
    center
        .record(&runtime, 0, "arrival", "Arrival", part("ready", "a"))
        .unwrap();
    center
        .record(&runtime, 1, "arrival", "Arrival", part("failed", "b"))
        .unwrap();
    center.settle(&runtime, HOUR).unwrap();
    assert_eq!(
        sent(&runtime),
        [
            pair("Ready to watch", "A download is in your library."),
            pair("Download failed", "1 download ready, 1 download failed."),
        ]
    );
    // The list inside the app still names them.
    assert_eq!(listed(&runtime)[0].1, "Dune is in your library.");
}

#[test]
fn quiet_hours_hold_notifications_and_end_with_one_summary() {
    let runtime = runtime(json!({"quietHours":"22:00–08:00","timezone":"UTC"}));
    let center = &runtime.notifications;
    for (index, kind) in ["ready", "ready", "failed", "attention", "stale"]
        .into_iter()
        .enumerate()
    {
        center
            .record(
                &runtime,
                night(),
                &format!("title-{index}"),
                "Title",
                part(kind, "x"),
            )
            .unwrap();
    }
    center.settle(&runtime, night() + SETTLE_MS).unwrap();
    assert_eq!(sent(&runtime), []);
    assert_eq!(listed(&runtime).len(), 5);
    // One sleep, until quiet hours end.
    assert_eq!(center.due.load(Ordering::Relaxed), night() + 9 * HOUR);
    center.settle(&runtime, night() + 5 * HOUR).unwrap();
    assert_eq!(sent(&runtime), []);

    // What was held survives a restart: it is stored, not remembered.
    assert_eq!(Queue::load(&runtime).unwrap().held.len(), 5);
    center.settle(&runtime, night() + 9 * HOUR).unwrap();
    assert_eq!(
        sent(&runtime),
        [pair(
            "While you were away",
            "2 downloads ready, 2 need attention, 1 monitor still searching."
        )]
    );
    assert_eq!(center.due.load(Ordering::Relaxed), 0);
    center.settle(&runtime, night() + 10 * HOUR).unwrap();
    assert_eq!(sent(&runtime).len(), 1);
}

#[test]
fn a_single_held_notification_leaves_as_itself() {
    let runtime = runtime(json!({"quietHours":"23:00–07:00","timezone":"UTC"}));
    let center = &runtime.notifications;
    center
        .record(&runtime, night(), "dune", "Dune", part("ready", "job"))
        .unwrap();
    center.settle(&runtime, night() + SETTLE_MS).unwrap();
    assert_eq!(center.due.load(Ordering::Relaxed), night() + 8 * HOUR);
    center.settle(&runtime, night() + 8 * HOUR).unwrap();
    assert_eq!(
        sent(&runtime),
        [pair("Ready to watch", "Dune is in your library.")]
    );
}

#[test]
fn turning_quiet_hours_off_releases_what_they_held() {
    let runtime = runtime(json!({"quietHours":"22:00–08:00","timezone":"UTC"}));
    let center = &runtime.notifications;
    for subject in ["dune", "arrival"] {
        center
            .record(&runtime, night(), subject, "Title", part("ready", subject))
            .unwrap();
    }
    center.settle(&runtime, night() + SETTLE_MS).unwrap();
    runtime
        .put("settings", "preferences", &json!({"quietHours":"Off"}))
        .unwrap();
    center.settle(&runtime, night() + HOUR).unwrap();
    assert_eq!(
        sent(&runtime),
        [pair("While you were away", "2 downloads ready.")]
    );

    // Turning notifications off while they are held drops them from the system, not the list.
    center
        .record(&runtime, night(), "dune", "Dune", part("failed", "job"))
        .unwrap();
    runtime
        .put(
            "settings",
            "preferences",
            &json!({"quietHours":"22:00–08:00","timezone":"UTC"}),
        )
        .unwrap();
    center.settle(&runtime, night() + 2 * HOUR).unwrap();
    runtime
        .put("settings", "preferences", &json!({"notifications":false}))
        .unwrap();
    center.settle(&runtime, night() + 3 * HOUR).unwrap();
    assert_eq!(sent(&runtime).len(), 1);
    assert!(Queue::load(&runtime).unwrap().held.is_empty());
    assert_eq!(listed(&runtime).len(), 3);
}

#[test]
fn a_refused_notification_is_logged_and_never_counted_as_sent() {
    let runtime = runtime(json!({}));
    let center = &runtime.notifications;
    center.sent.refuse.store(true, Ordering::Relaxed);
    center
        .record(&runtime, 0, "dune", "Dune", part("ready", "job"))
        .unwrap();
    center.settle(&runtime, HOUR).unwrap();
    assert_eq!(sent(&runtime), []);
    let logs = runtime.logs(None).unwrap();
    assert_eq!(logs[0]["message"], "The system refused a notification");
    assert_eq!(logs[0]["level"], "warning");
    // The list inside the app does not depend on the system.
    assert_eq!(listed(&runtime).len(), 1);
}

#[tokio::test]
async fn the_test_notification_reports_what_the_system_answered() {
    let runtime = runtime(json!({"notifySound":true,"notifications":false}));
    let answer = test(&runtime).await.unwrap();
    assert_eq!(answer["sent"], true);
    assert_eq!(answer["problem"], Value::Null);
    assert!(answer["where"]
        .as_str()
        .is_some_and(|place| !place.is_empty()));
    assert_eq!(
        *runtime.notifications.sent.sent.lock().unwrap(),
        [(
            "MoviBox".into(),
            "This is a test notification.".into(),
            true
        )]
    );
    // A test is not an event: the list stays as it was.
    assert_eq!(listed(&runtime), []);

    runtime
        .notifications
        .sent
        .refuse
        .store(true, Ordering::Relaxed);
    let answer = test(&runtime).await.unwrap();
    assert_eq!(answer["sent"], false);
    assert_eq!(answer["problem"], "The system said no.");
    assert_eq!(
        runtime.logs(None).unwrap()[0]["message"],
        "The system refused the test notification"
    );
}

#[test]
fn the_list_keeps_the_latest_hundred_and_tracks_what_was_read() {
    let runtime = runtime(json!({}));
    let center = &runtime.notifications;
    for index in 0..(KEEP as i64 + 5) {
        center
            .record(
                &runtime,
                index,
                &format!("title-{index}"),
                "Title",
                part("ready", "x"),
            )
            .unwrap();
    }
    let items = list(&runtime).unwrap();
    assert_eq!(items.len(), KEEP);
    assert_eq!(items[0]["at"], 5);
    assert_eq!(items[KEEP - 1]["at"], KEEP as i64 + 4);
    // Only what the list shows is stored on an item.
    let mut fields: Vec<_> = items[0].as_object().unwrap().keys().collect();
    fields.sort();
    assert_eq!(
        fields,
        ["at", "body", "id", "kind", "read", "target", "title"]
    );

    let first = items[0]["id"].clone();
    mark_read(&runtime, &json!({"ids":[first]})).unwrap();
    let unread = |runtime: &Runtime| {
        list(runtime)
            .unwrap()
            .iter()
            .filter(|item| item["read"] == false)
            .count()
    };
    assert_eq!(unread(&runtime), KEEP - 1);
    mark_read(&runtime, &json!({})).unwrap();
    assert_eq!(unread(&runtime), 0);

    // News about a title that was read makes it unread again.
    center
        .record(
            &runtime,
            KEEP as i64 + 5,
            "title-104",
            "Title",
            part("failed", "y"),
        )
        .unwrap();
    assert_eq!(unread(&runtime), 1);

    clear(&runtime).unwrap();
    assert_eq!(list(&runtime).unwrap(), Vec::<Value>::new());
    // Clearing the list does not cancel what the system has yet to show.
    center.settle(&runtime, HOUR).unwrap();
    assert_eq!(sent(&runtime).len(), KEEP + 5);
}

#[test]
fn a_restart_sends_what_was_waiting_and_forgets_removed_monitors() {
    let runtime = runtime(json!({}));
    let center = &runtime.notifications;
    center
        .record(&runtime, 0, "dune", "Dune", part("ready", "job"))
        .unwrap();
    for id in ["kept", "gone"] {
        center
            .searching_for_a_week(&runtime, id, "searching", 0)
            .unwrap();
    }
    runtime.put("rule", "kept", &json!({"id":"kept"})).unwrap();
    resume(&runtime, None);
    assert_eq!(
        sent(&runtime),
        [pair("Ready to watch", "Dune is in your library.")]
    );
    assert!(runtime
        .get("notification-monitor", "kept")
        .unwrap()
        .is_some());
    assert_eq!(runtime.get("notification-monitor", "gone").unwrap(), None);
}

/// What a full list adds to every snapshot. Runs with the other figures:
/// `cargo test --release --manifest-path src-tauri/Cargo.toml snapshot_cost -- --ignored --nocapture`
#[test]
#[ignore = "benchmark"]
fn snapshot_cost_of_a_full_notification_list() {
    let runtime = runtime(json!({}));
    for index in 0..KEEP as i64 {
        let mut text = part("ready", "job");
        text.body = format!(
            "Fixture Show S01E{index:02}: the 4K copy replaced the older one in your library."
        );
        runtime
            .notifications
            .record(
                &runtime,
                index,
                &format!("tt{index:07}"),
                "Fixture Show",
                text,
            )
            .unwrap();
    }
    let median = |run: &dyn Fn()| {
        let mut samples: Vec<f64> = (0..200)
            .map(|_| {
                let started = std::time::Instant::now();
                run();
                started.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        samples.sort_by(f64::total_cmp);
        samples[100]
    };
    let reading = median(&|| {
        std::hint::black_box(list(&runtime).unwrap());
    });
    let items = json!({"notifications":list(&runtime).unwrap()});
    let first = crate::moviebox::revisions::unknown_parts(items.clone(), &Value::Null);
    let comparing = median(&|| {
        std::hint::black_box(crate::moviebox::revisions::unknown_parts(
            items.clone(),
            &first["revisions"],
        ));
    });
    let idle = crate::moviebox::revisions::unknown_parts(items.clone(), &first["revisions"]);
    assert!(idle.get("notifications").is_none());
    println!(
        "notifications · {KEEP} entries: {:.1} kB in a first reply, nothing in an idle one; reading costs {reading:.3} ms, comparing {comparing:.3} ms",
        items["notifications"].to_string().len() as f64 / 1000.0
    );
}

#[test]
fn a_download_reports_each_ending_once_even_across_a_restart() {
    let runtime = runtime(json!({}));
    let center = &runtime.notifications;
    // A minute apart, so nothing here merges into the entry before it.
    let clock = std::cell::Cell::new(0);
    let check = |job: &AcquisitionJob, previous: &str| {
        clock.set(clock.get() + MINUTE);
        center
            .download_checked(&runtime, job, &[], previous, clock.get())
            .unwrap()
    };
    let ready = pair("Ready to watch", "Dune is in your library.");
    check(&movie("job-1", "downloading"), "queued");
    check(&movie("job-1", "done"), "downloading");
    assert_eq!(listed(&runtime), [ready.clone()]);

    // After a restart the status it had before is unknown. Removing it from the list, or
    // anything else that touches a finished download, says nothing new.
    check(&movie("job-1", "done"), "");
    check(&movie("job-1", "done"), "done");
    assert_eq!(listed(&runtime).len(), 1);

    // A failure is reported once, and again only after another try.
    let mut failed = movie("job-2", "error");
    failed.error = Some("No space left on the disk.".into());
    check(&failed, "downloading");
    check(&failed, "");
    assert_eq!(listed(&runtime).len(), 2);
    check(&movie("job-2", "queued"), "");
    check(&failed, "queued");
    assert_eq!(listed(&runtime).len(), 3);
    check(&movie("job-2", "queued"), "error");
    check(&movie("job-2", "done"), "downloading");
    assert_eq!(listed(&runtime).len(), 4);

    // A download that fails straight after a restart is still reported.
    let mut early = movie("job-3", "error");
    early.error = Some("No space left on the disk.".into());
    check(&early, "");
    assert_eq!(listed(&runtime).len(), 5);
}

#[test]
fn downloads_that_ended_before_this_version_are_not_reported_late() {
    let runtime = runtime(json!({}));
    let center = &runtime.notifications;
    let jobs = [
        movie("old-done", "done"),
        movie("old-failed", "error"),
        movie("running", "downloading"),
    ];
    resume(&runtime, Some(&jobs));
    for job in &jobs[..2] {
        center.download_checked(&runtime, job, &[], "", 0).unwrap();
    }
    assert!(listed(&runtime).is_empty());
    center
        .download_checked(&runtime, &movie("running", "done"), &[], "downloading", 0)
        .unwrap();
    assert_eq!(listed(&runtime).len(), 1);

    // Downloads that are gone, or running again, are forgotten at the next start.
    resume(&runtime, Some(&[movie("running", "done")]));
    assert_eq!(
        runtime.get("notification-queue", "reported").unwrap(),
        Some(json!({"jobs":{"running":"done"}}))
    );
    // Without the list of downloads nothing is forgotten.
    resume(&runtime, None);
    assert_eq!(
        runtime.get("notification-queue", "reported").unwrap(),
        Some(json!({"jobs":{"running":"done"}}))
    );
}

#[test]
fn every_file_of_a_batch_is_reported_once_and_the_batch_speaks_at_the_end() {
    let runtime = runtime(json!({}));
    let center = &runtime.notifications;
    let mut jobs = [episode(1, "done"), episode(2, "downloading")];
    center
        .download_checked(&runtime, &jobs[0], &jobs, "downloading", 0)
        .unwrap();
    assert!(listed(&runtime).is_empty());
    jobs[1].status = "done".into();
    center
        .download_checked(&runtime, &jobs[1], &jobs, "downloading", 0)
        .unwrap();
    // Touching the first file again after a restart does not repeat the batch.
    center
        .download_checked(&runtime, &jobs[0], &jobs, "", 0)
        .unwrap();
    assert_eq!(
        listed(&runtime),
        [pair(
            "Ready to watch",
            "Severance · Season 2 is in your library · 2 episodes"
        )]
    );
}
