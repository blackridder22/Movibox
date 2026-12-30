//! Locks what `snapshot` reports per download and measures what building one costs.
use super::{tests::runtime_on, *};
use crate::acquisition::AcquisitionHistoryEntry;

fn store() -> (Runtime, AcquisitionState, PathBuf) {
    let dir = std::env::temp_dir().join(format!("movibox-snapshot-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let state =
        AcquisitionState::from_connection(Connection::open(dir.join("db.sqlite3")).unwrap())
            .unwrap();
    let runtime = runtime_on(state.db.clone());
    (runtime, state, dir)
}

fn job(index: usize) -> AcquisitionJob {
    let episode = (index % 24 + 1) as i32;
    AcquisitionJob {
        id: format!("job-{index}"),
        media_id: format!("tt{index:07}"),
        media_type: "series".into(),
        title: format!("Fixture Show S01E{episode:02}"),
        subtitle: None,
        poster: None,
        season: Some(1),
        episode: Some(episode),
        stream_label: Some("1080p WEB-DL".into()),
        provider: Some("torbox".into()),
        info_hash: None,
        file_index: None,
        source_context: json!({"moviebox":true,"bundleId":format!("bundle-{}", index / 10),"episodes":[episode]}),
        url: String::new(),
        headers: Default::default(),
        path: format!("/nonexistent/movibox/job-{index}.mkv"),
        status: if index % 3 == 0 {
            "downloading"
        } else {
            "queued"
        }
        .into(),
        received_bytes: 1_000_000,
        total_bytes: Some(4_000_000_000),
        error: None,
        attempt: 1,
        scheduled_at: None,
        created_at: 1_700_000_000 + index as i64,
        updated_at: 1_700_000_000 + index as i64,
        completed_at: None,
    }
}

fn archive(runtime: &Runtime, job_id: &str, finished_at: i64) {
    let entry = AcquisitionHistoryEntry {
        id: format!("{job_id}:completed:{finished_at}"),
        job_id: job_id.into(),
        media_id: "tt0000001".into(),
        label: "Fixture Show S01E01".into(),
        status: "completed".into(),
        quality: "1080p WEB-DL".into(),
        provider: Some("torbox".into()),
        destination: format!("/nonexistent/movibox/{job_id}.mkv"),
        size: 4.0,
        season: 1,
        episodes: vec![1],
        attempt: 1,
        started_at: finished_at - 600,
        finished_at,
        trigger: "manual".into(),
        rule_id: None,
        bundle_id: None,
        error: None,
        file_exists: false,
    };
    runtime
        .db
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO acquisition_history (id, job_id, payload, status, finished_at) VALUES (?1,?2,?3,?4,?5)",
            params![
                entry.id,
                entry.job_id,
                serde_json::to_string(&entry).unwrap(),
                entry.status,
                entry.finished_at
            ],
        )
        .unwrap();
}

fn events(value: &Value) -> Vec<&str> {
    value["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| event.as_str().unwrap())
        .collect()
}

#[test]
fn snapshot_reports_the_newest_thirty_events_of_each_download() {
    let (runtime, state, dir) = store();
    for index in 0..3 {
        state.save_job(&job(index)).unwrap();
    }
    runtime.put("hidden-job", "job-2", &json!({})).unwrap();
    archive(&runtime, "job-0", 1_700_000_500);
    archive(&runtime, "job-old", 1_700_000_400);
    archive(&runtime, "job-silent", 1_700_000_300);
    for step in 0..35 {
        runtime
            .log("info", "download", &format!("step {step}"), Some("job-0"))
            .unwrap();
        runtime.log("info", "rule", "Rule checked", None).unwrap();
    }
    runtime
        .log("info", "download", "Download queued", Some("job-1"))
        .unwrap();
    runtime
        .log("error", "download", "Download error", Some("job-1"))
        .unwrap();
    runtime
        .log("info", "download", "Download done", Some("job-old"))
        .unwrap();
    runtime
        .log("info", "download", "Download hidden", Some("job-2"))
        .unwrap();

    let snapshot = runtime.snapshot(&state).unwrap();
    let jobs = snapshot["jobs"].as_array().unwrap();
    assert_eq!(
        jobs.iter().map(|job| &job["id"]).collect::<Vec<_>>(),
        ["job-1", "job-0"]
    );
    assert_eq!(
        events(&jobs[0]),
        ["error · Download error", "info · Download queued"]
    );
    let newest: Vec<String> = (5..35)
        .rev()
        .map(|step| format!("info · step {step}"))
        .collect();
    assert_eq!(events(&jobs[1]), newest);

    let history = snapshot["history"].as_array().unwrap();
    assert_eq!(
        history
            .iter()
            .map(|entry| &entry["jobId"])
            .collect::<Vec<_>>(),
        ["job-0", "job-old", "job-silent"]
    );
    assert_eq!(events(&history[0]), newest);
    assert_eq!(events(&history[1]), ["info · Download done"]);
    assert!(events(&history[2]).is_empty());

    // The activity list still carries every area, newest first, capped at 200.
    let logs = snapshot["logs"].as_array().unwrap();
    assert_eq!(logs.len(), 74);
    assert_eq!(logs[0]["message"], "Download hidden");
    assert_eq!(logs[73]["message"], "step 0");
    let _ = std::fs::remove_dir_all(dir);
}

/// `cargo test --release --manifest-path src-tauri/Cargo.toml snapshot_cost -- --ignored --nocapture`
#[test]
#[ignore = "benchmark"]
fn snapshot_cost() {
    for (name, jobs, history, logs, library) in [
        ("new install", 3, 20, 500, 20),
        ("regular use", 20, 150, 5000, 150),
        ("heavy use", 40, 600, 5000, 400),
    ] {
        let (runtime, state, dir) = store();
        for index in 0..jobs {
            state.save_job(&job(index)).unwrap();
        }
        for index in 0..history {
            archive(
                &runtime,
                &format!("done-{index}"),
                1_700_000_000 + index as i64,
            );
        }
        for index in 0..library {
            runtime
                .put(
                    "library",
                    &format!("done-{index}"),
                    &json!({"id":format!("done-{index}"),"mediaId":format!("tt{index:07}"),"label":"Fixture Show S01E01","path":format!("/nonexistent/movibox/done-{index}.mkv"),"size":4.0,"quality":"1080p WEB-DL"}),
                )
                .unwrap();
            runtime
                .put(
                    "media",
                    &format!("tt{index:07}"),
                    &json!({"id":format!("tt{index:07}"),"title":"Fixture Show","year":"2024","kind":"series","overview":"A fixture used to measure the snapshot.","genres":["Drama","Mystery"]}),
                )
                .unwrap();
        }
        {
            // One transaction: `log` trims and commits per row, which would dominate the seeding.
            let db = runtime.db.lock().unwrap();
            db.execute_batch("BEGIN").unwrap();
            for index in 0..logs {
                let subject = match index % 4 {
                    0 => None,
                    1 => Some(format!("job-{}", index % jobs)),
                    _ => Some(format!("done-{}", index % history)),
                };
                db.execute(
                    "INSERT INTO moviebox_logs(at,level,area,message,subject) VALUES (?1,'info','download',?2,?3)",
                    params![1_700_000_000 + index as i64, format!("Download step {index}"), subject],
                )
                .unwrap();
            }
            db.execute_batch("COMMIT").unwrap();
        }
        for _ in 0..3 {
            runtime.snapshot(&state).unwrap();
        }
        let mut samples: Vec<f64> = (0..25)
            .map(|_| {
                let started = std::time::Instant::now();
                let snapshot = runtime.snapshot(&state).unwrap();
                let elapsed = started.elapsed().as_secs_f64() * 1000.0;
                std::hint::black_box(snapshot);
                elapsed
            })
            .collect();
        samples.sort_by(f64::total_cmp);
        let bytes = runtime.snapshot(&state).unwrap().to_string().len();
        println!(
            "snapshot · {name}: {jobs} jobs, {history} history, {logs} logs, {library} files → median {:.2} ms, min {:.2} ms, p90 {:.2} ms, {} kB",
            samples[12],
            samples[0],
            samples[22],
            bytes / 1000
        );
        // What a refresh sends once the webview holds a snapshot: nothing while idle, and only
        // the downloads while one of them makes progress.
        let first = revisions::unknown_parts(runtime.snapshot(&state).unwrap(), &Value::Null);
        let mut marking: Vec<f64> = (0..25)
            .map(|_| {
                let snapshot = runtime.snapshot(&state).unwrap();
                let started = std::time::Instant::now();
                std::hint::black_box(revisions::unknown_parts(snapshot, &first["revisions"]));
                started.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        marking.sort_by(f64::total_cmp);
        let idle = revisions::unknown_parts(runtime.snapshot(&state).unwrap(), &first["revisions"]);
        let mut moving = job(0);
        moving.received_bytes += 8_000_000;
        moving.updated_at += 1;
        state.save_job(&moving).unwrap();
        let progress =
            revisions::unknown_parts(runtime.snapshot(&state).unwrap(), &first["revisions"]);
        println!(
            "reply · {name}: first {} kB, idle {} B, progress {} kB ({:?}); comparing costs {:.2} ms",
            first.to_string().len() / 1000,
            idle.to_string().len(),
            progress.to_string().len() / 1000,
            progress
                .as_object()
                .unwrap()
                .keys()
                .filter(|key| *key != "revisions")
                .collect::<Vec<_>>(),
            marking[12]
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
