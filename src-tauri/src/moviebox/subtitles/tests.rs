//! Subtitle flows against stand-in servers on this computer. Nothing here reaches the network,
//! the system credential store or the Trash.
use super::*;
use crate::moviebox::tests::runtime_on;
use axum::{
    body::Body,
    http::{Request, Response},
    Router,
};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};

const SRT: &str = "1\n00:00:00,000 --> 00:00:01,000\nBonjour\n";
/// A session token whose own expiry is the first day of 2100.
const TOKEN: &str = "eyJhbGciOiJub25lIn0.eyJleHAiOjQxMDI0NDQ4MDB9.sig";
const RELEASE: &str = "Show.S01E02.1080p.WEB-DL.H.264-NTb";
const DAY: i64 = 86_400_000;

struct Hit {
    path: String,
    query: String,
    authorization: Option<String>,
    key: Option<String>,
    agent: Option<String>,
}

async fn serve<F>(answer: F) -> String
where
    F: Fn(&Hit) -> Response<Body> + Clone + Send + Sync + 'static,
{
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(move |request: Request<Body>| {
        let answer = answer.clone();
        async move {
            let header = |name: &str| {
                request
                    .headers()
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned)
            };
            answer(&Hit {
                path: request.uri().path().to_owned(),
                query: request.uri().query().unwrap_or("").to_owned(),
                authorization: header("authorization"),
                key: header("api-key"),
                agent: header("user-agent"),
            })
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

fn reply(status: u16, body: impl Into<Body>) -> Response<Body> {
    Response::builder()
        .status(status)
        .body(body.into())
        .unwrap()
}

fn data(value: Value) -> Response<Body> {
    reply(200, value.to_string())
}

/// One OpenSubtitles search result for episode 2 of season 1 of the fixture show.
fn listing(file_id: u64, release: &str, extra: Value) -> Value {
    let mut attributes = json!({
        "language":"fr","release":release,"download_count":10,
        "feature_details":{"season_number":1,"episode_number":2,"parent_imdb_id":903747},
        "files":[{"file_id":file_id,"file_name":format!("{release}.srt")}]
    });
    for (key, value) in extra.as_object().unwrap() {
        attributes[key] = value.clone();
    }
    json!({ "attributes": attributes })
}

fn connect(runtime: &Runtime, api: &str, credential: Value) {
    *runtime.subtitles.api.lock().unwrap() = Some(format!("{api}/api/v1"));
    *runtime.subtitles.credential.lock().unwrap() = Some(credential.to_string());
    runtime.remove("subtitle-account", "opensubtitles").unwrap();
    let mut preferences = runtime.prefs().unwrap();
    preferences["subtitlesAccount"] = json!({"connected":true});
    runtime
        .put("settings", "preferences", &preferences)
        .unwrap();
}

struct Bench {
    root: PathBuf,
    runtime: Runtime,
    acquisition: AcquisitionState,
    video: PathBuf,
}

impl Bench {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("movibox-subtitles-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let acquisition = AcquisitionState::from_connection(
            rusqlite::Connection::open(root.join("db.sqlite3")).unwrap(),
        )
        .unwrap();
        let runtime = runtime_on(acquisition.db.clone());
        let video = root.join(format!("{RELEASE}.mkv"));
        std::fs::write(&video, vec![0u8; 131072]).unwrap();
        Self {
            root,
            runtime,
            acquisition,
            video,
        }
    }
    /// A finished download of the fixture episode, two days old.
    fn job(&self, id: &str) -> AcquisitionJob {
        let job: AcquisitionJob = serde_json::from_value(json!({
            "id":id,"mediaId":"tt0903747","mediaType":"series","title":"Show","subtitle":null,
            "poster":null,"season":1,"episode":2,"streamLabel":null,"provider":null,"infoHash":null,
            "fileIndex":null,"sourceContext":{},"url":"","headers":{},"path":self.video,
            "status":"done","receivedBytes":131072,"totalBytes":131072,"error":null,"attempt":1,
            "scheduledAt":null,"createdAt":0,"updatedAt":1,"completedAt":now() - 2 * DAY
        }))
        .unwrap();
        self.acquisition.save_job(&job).unwrap();
        job
    }
    /// An enabled add-on already known to offer subtitles, so no manifest is requested.
    fn addon(&self, id: &str, name: &str, base: &str) {
        let mut preferences = self.runtime.prefs().unwrap();
        let mut addons = preferences["addons"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        addons.push(
            json!({"id":id,"name":name,"url":format!("{base}/manifest.json"),"enabled":true}),
        );
        preferences["addons"] = json!(addons);
        self.runtime
            .put("settings", "preferences", &preferences)
            .unwrap();
        let manifest =
            json!({"id":id,"name":name,"types":["series","movie"],"resources":["subtitles"]});
        self.runtime
            .put("manifest", id, &json!({"at":now(),"manifest":manifest}))
            .unwrap();
    }
    fn task(&self, id: &str) -> Value {
        self.runtime.get("subtitle-job", id).unwrap().unwrap()
    }
    fn sidecar(&self, language: &str) -> PathBuf {
        self.video.with_extension(format!("{language}.srt"))
    }
}

impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn hash_uses_both_ends_of_the_file() {
    let bench = Bench::new();
    let mut bytes = vec![0u8; 131072];
    bytes[0] = 1;
    bytes[131064] = 2;
    std::fs::write(&bench.video, bytes).unwrap();
    assert_eq!(
        file_hash(&bench.video).unwrap(),
        ("0000000000020003".into(), 131072)
    );
}

#[test]
fn credentials_cannot_be_redirected_to_an_arbitrary_api_host() {
    assert_eq!(
        api_base("https://vip-api.opensubtitles.com/").unwrap(),
        "https://vip-api.opensubtitles.com/api/v1"
    );
    assert!(api_base("https://api.opensubtitles.com.attacker.invalid").is_err());
}

#[tokio::test]
async fn one_failing_addon_never_hides_another_or_cools_down_stream_searches() {
    let bench = Bench::new();
    let files = serve(|_| reply(200, SRT)).await;
    let gone = serve(|_| reply(404, "")).await;
    let target = format!("{files}/french.srt");
    let moved = serve(move |_| {
        Response::builder()
            .status(301)
            .header("location", &target)
            .body(Body::empty())
            .unwrap()
    })
    .await;
    let broken = serve(|hit| {
        if hit.path.starts_with("/subtitles/") {
            reply(500, "")
        } else {
            data(json!({"streams":[]}))
        }
    })
    .await;
    let working = serve(move |hit| {
        assert!(hit.path.contains("tt0903747:1:2") || hit.path.contains("tt0903747%3A1%3A2"));
        data(json!({"subtitles":[
            {"lang":"eng","url":format!("{gone}/english.srt")},
            {"lang":"fre","url":format!("{gone}/french.srt")},
            {"lang":"fr","url":format!("{moved}/french")},
        ]}))
    })
    .await;
    bench.addon("broken", "Broken add-on", &broken);
    let job = bench.job("one");
    let original = std::fs::read(&bench.video).unwrap();

    // Alone, the failing add-on is named, as something to wait out rather than to fix.
    let error = bench
        .runtime
        .acquire_subtitle(&job, "fr", &json!({"addons":true}))
        .await
        .unwrap_err();
    assert_eq!(error.reason, "provider_unavailable");
    assert!(error.message.contains("Broken add-on could not be reached"));
    // Its stream searches go on: the cool-down belongs to subtitle requests alone.
    bench
        .runtime
        .requests
        .json(
            bench
                .runtime
                .client
                .get(format!("{broken}/stream/series/tt0903747.json")),
            Lane::Search,
            0,
        )
        .await
        .unwrap();

    // With a second add-on that works, the first one failing changes nothing. A link that is
    // gone is skipped, and a redirect is followed.
    bench.addon("working", "Working add-on", &working);
    let message = bench
        .runtime
        .acquire_subtitle(&job, "fr", &json!({"addons":true}))
        .await
        .unwrap();
    assert!(message.starts_with("French subtitle saved"));
    assert!(message.ends_with("from Working add-on"));
    assert!(std::fs::read_to_string(bench.sidecar("fr"))
        .unwrap()
        .contains("Bonjour"));
    assert!(!bench.sidecar("en").exists());
    assert_eq!(std::fs::read(&bench.video).unwrap(), original);
}

#[tokio::test]
async fn a_lost_sign_in_still_uses_addons_and_exact_matching_says_what_it_skipped() {
    let bench = Bench::new();
    let files = serve(|_| reply(200, SRT)).await;
    let addon = serve(move |_| {
        data(json!({"subtitles":[{"lang":"fre","url":format!("{files}/french.srt")}]}))
    })
    .await;
    bench.addon("subs", "Owned subtitles", &addon);
    // Settings say connected, but the saved sign-in can no longer be read.
    let mut preferences = bench.runtime.prefs().unwrap();
    preferences["subtitlesAccount"] = json!({"connected":true});
    bench
        .runtime
        .put("settings", "preferences", &preferences)
        .unwrap();
    let job = bench.job("two");
    let search = |policy: Value| {
        let (runtime, job) = (bench.runtime.clone(), job.clone());
        async move { runtime.acquire_subtitle(&job, "fr", &policy).await }
    };

    // The add-on's result does not say which release it is for, so exact matching passes it over
    // and says so instead of reporting that nothing exists.
    let strict = search(json!({"addons":true,"exactOnly":true}))
        .await
        .unwrap_err();
    assert_eq!(strict.reason, "no_safe_match");
    assert!(strict
        .message
        .starts_with("1 French subtitle was found, but none is confirmed for this exact file"));
    assert!(!bench.sidecar("fr").exists());

    let message = search(json!({"addons":true})).await.unwrap();
    assert!(message.contains("matches the episode only"));
    assert!(bench.sidecar("fr").is_file());

    // With no other source, the sign-in is what the user has to fix.
    std::fs::remove_file(bench.sidecar("fr")).unwrap();
    let alone = search(json!({"addons":false})).await.unwrap_err();
    assert_eq!(alone.reason, "authentication");
    assert!(alone.message.contains("Connect it again in Settings"));

    // And with nothing connected at all, the next step is to connect something.
    preferences["subtitlesAccount"] = json!({"connected":false});
    bench
        .runtime
        .put("settings", "preferences", &preferences)
        .unwrap();
    let nothing = search(json!({"addons":false})).await.unwrap_err();
    assert_eq!(nothing.reason, "not_configured");
    assert!(nothing
        .message
        .contains("Connect OpenSubtitles or add a subtitle add-on"));
}

#[tokio::test]
async fn a_used_up_allowance_stops_opensubtitles_downloads_and_nothing_else() {
    let bench = Bench::new();
    let files = serve(|_| reply(200, SRT)).await;
    let api = serve(|hit| match hit.path.as_str() {
        "/api/v1/subtitles" => {
            data(json!({"data":[listing(7, RELEASE, json!({"moviehash_match":true}))]}))
        }
        "/api/v1/download" => reply(406, ""),
        _ => reply(404, ""),
    })
    .await;
    connect(&bench.runtime, &api, json!({"key":"fixture-key"}));
    let job = bench.job("three");

    // The service refuses the download: the limit is remembered and waited out.
    let error = bench
        .runtime
        .acquire_subtitle(&job, "fr", &json!({"addons":true}))
        .await
        .unwrap_err();
    assert_eq!(error.reason, "quota");
    assert!(error.retry_at > now());
    assert_eq!(bench.runtime.subtitle_limit_until(), error.retry_at);
    let status = bench.runtime.subtitle_status(false).await.unwrap();
    assert_eq!(status["state"], "limit");
    assert_eq!(status["limitUntil"], error.retry_at);

    // An add-on is not held back by it, and OpenSubtitles is not asked for the file again.
    let addon = serve(move |_| {
        data(json!({"subtitles":[{"lang":"fre","url":format!("{files}/french.srt")}]}))
    })
    .await;
    bench.addon("subs", "Owned subtitles", &addon);
    let message = bench
        .runtime
        .acquire_subtitle(&job, "fr", &json!({"addons":true}))
        .await
        .unwrap();
    assert!(message.ends_with("from Owned subtitles"));

    // Connecting again clears the limit, as a new account has its own allowance.
    bench.runtime.disconnect_subtitles().unwrap();
    assert_eq!(bench.runtime.subtitle_limit_until(), 0);
    let status = bench.runtime.subtitle_status(false).await.unwrap();
    assert_eq!(status["state"], "disconnected");
}

#[tokio::test]
async fn an_expired_session_is_renewed_and_a_refused_password_is_not_tried_again() {
    let bench = Bench::new();
    let logins = Arc::new(AtomicUsize::new(0));
    let refuse = Arc::new(AtomicBool::new(false));
    let seen = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
    let api = serve({
        let (logins, refuse, seen) = (logins.clone(), refuse.clone(), seen.clone());
        move |hit| match hit.path.as_str() {
            "/api/v1/login" => {
                logins.fetch_add(1, SeqCst);
                assert_eq!(hit.key.as_deref(), Some("fixture-key"));
                assert!(hit.agent.as_deref().unwrap().starts_with("MoviBox v"));
                if refuse.load(SeqCst) {
                    reply(401, "")
                } else {
                    data(json!({"token":TOKEN,"base_url":"api.opensubtitles.com","status":200}))
                }
            }
            "/api/v1/subtitles" => {
                seen.lock().unwrap().push(hit.authorization.clone());
                if hit.authorization.as_deref() == Some("Bearer revoked") {
                    reply(401, "")
                } else {
                    data(json!({"data":[]}))
                }
            }
            _ => reply(404, ""),
        }
    })
    .await;
    let signed_in = |token: &str, expires: i64| json!({"key":"fixture-key","token":token,"expiresAt":expires,"username":"someone","password":"correct horse"});
    bench.job("four");
    let target = bench
        .runtime
        .subtitle_target(&bench.acquisition, "four")
        .unwrap();
    let french = vec!["fr".to_owned()];
    let last_seen = || seen.lock().unwrap().last().cloned().unwrap();

    // The session ran out yesterday: MoviBox signs in again by itself and searches with it.
    connect(&bench.runtime, &api, signed_in("stale", now() - DAY));
    let found = bench
        .runtime
        .collect_subtitles(&target, &french, false)
        .await
        .unwrap();
    assert_eq!(found.sources[0].state, "empty");
    assert_eq!(logins.load(SeqCst), 1);
    assert_eq!(last_seen(), Some(format!("Bearer {TOKEN}")));
    let saved: Value = serde_json::from_str(
        bench
            .runtime
            .subtitles
            .credential
            .lock()
            .unwrap()
            .as_deref()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(saved["token"], TOKEN);
    assert_eq!(saved["expiresAt"], 4_102_444_800_000_i64);
    let status = bench.runtime.subtitle_status(false).await.unwrap();
    assert_eq!(status["state"], "connected");
    assert_eq!(status["sessionUntil"], 4_102_444_800_000_i64);
    // The password is in the credential store and nowhere else.
    assert_eq!(saved["password"], "correct horse");
    for kind in ["settings", "subtitle-account", "subtitle-job"] {
        let stored = json!(bench.runtime.list(kind).unwrap()).to_string();
        assert!(!stored.contains("correct horse") && !stored.contains(TOKEN));
    }
    assert!(!status.to_string().contains("correct horse"));

    // A token the service no longer accepts is renewed once, and the search repeated.
    connect(&bench.runtime, &api, signed_in("revoked", now() + DAY));
    let english = vec!["en".to_owned()];
    let found = bench
        .runtime
        .collect_subtitles(&target, &english, false)
        .await
        .unwrap();
    assert_eq!(found.sources[0].state, "empty");
    assert_eq!(logins.load(SeqCst), 2);
    assert_eq!(last_seen(), Some(format!("Bearer {TOKEN}")));

    // The password was changed elsewhere: MoviBox stops sending it, says so, and still searches
    // with the API key alone.
    refuse.store(true, SeqCst);
    connect(&bench.runtime, &api, signed_in("stale", now() - DAY));
    let german = vec!["de".to_owned()];
    for _ in 0..2 {
        let found = bench
            .runtime
            .collect_subtitles(&target, &german, false)
            .await
            .unwrap();
        assert_eq!(found.sources[0].state, "empty");
        assert_eq!(last_seen(), None);
    }
    assert_eq!(logins.load(SeqCst), 3);
    let status = bench.runtime.subtitle_status(false).await.unwrap();
    assert_eq!(status["state"], "wrong_password");

    // A sign-in saved by an earlier version has no password to renew with.
    connect(
        &bench.runtime,
        &api,
        json!({"key":"fixture-key","token":"stale","expiresAt":now() - DAY}),
    );
    let status = bench.runtime.subtitle_status(false).await.unwrap();
    assert_eq!(status["state"], "expired");
    assert_eq!(status["renews"], false);
    assert_eq!(logins.load(SeqCst), 3);
}

#[tokio::test]
async fn an_episode_with_no_subtitle_yet_waits_quietly_and_is_found_later() {
    let bench = Bench::new();
    let files = serve(|_| reply(200, SRT)).await;
    let published = Arc::new(AtomicBool::new(false));
    let queries = Arc::new(Mutex::new(Vec::<String>::new()));
    let api = serve({
        let (published, queries) = (published.clone(), queries.clone());
        move |hit| match hit.path.as_str() {
            "/api/v1/subtitles" => {
                queries.lock().unwrap().push(hit.query.clone());
                if published.load(SeqCst) {
                    data(json!({"data":[listing(7, RELEASE, json!({}))]}))
                } else {
                    data(json!({"data":[]}))
                }
            }
            "/api/v1/download" => data(json!({
                "link":format!("{files}/french.srt"),"remaining":19,
                "reset_time_utc":"2099-01-01T00:00:00.000Z"
            })),
            _ => reply(404, ""),
        }
    })
    .await;
    connect(&bench.runtime, &api, json!({"key":"fixture-key"}));
    let job = bench.job("five");
    let policy = json!({"enabled":true,"languages":["fr"],"addons":true});
    assert!(bench
        .runtime
        .queue_subtitle_task(&job, "fr", &policy, false, false)
        .unwrap());

    assert!(bench
        .runtime
        .run_subtitle_task(&bench.acquisition, || {})
        .await
        .unwrap());
    let task = bench.task("five:fr");
    assert_eq!(task["state"], "waiting");
    assert_eq!(task["reason"], "no_match");
    assert_eq!(
        task["message"],
        "No French subtitle found yet. MoviBox keeps looking."
    );
    let wait = task["nextCheckAt"].as_i64().unwrap() - now();
    assert!((3_500_000..=3_600_000).contains(&wait), "{wait}");
    // A series is looked up by the show's id with its season and episode numbers.
    let query = queries.lock().unwrap()[0].clone();
    assert!(query.contains("parent_imdb_id=903747"), "{query}");
    assert!(query.contains("season_number=1") && query.contains("episode_number=2"));
    assert!(query.contains("moviehash=") && !query.contains("&imdb_id="));
    // Noted against the download as information, never as a problem with it.
    let events = bench.runtime.download_events().unwrap();
    assert_eq!(
        events["five"],
        ["info · No French subtitle found yet. MoviBox keeps looking."]
    );
    // Nothing is due until then.
    assert!(!bench
        .runtime
        .run_subtitle_task(&bench.acquisition, || {})
        .await
        .unwrap());

    // The subtitle is published, and the next look (here: after a restart) finds it.
    published.store(true, SeqCst);
    let later = runtime_on(bench.acquisition.db.clone());
    connect(&later, &api, json!({"key":"fixture-key"}));
    let mut due = bench.task("five:fr");
    due["nextCheckAt"] = json!(now() - 1);
    later.put("subtitle-job", "five:fr", &due).unwrap();
    assert!(later
        .run_subtitle_task(&bench.acquisition, || {})
        .await
        .unwrap());
    let task = bench.task("five:fr");
    assert_eq!(task["state"], "done");
    assert_eq!(
        task["message"],
        "French subtitle saved · made for the same release · from OpenSubtitles"
    );
    assert_eq!(task["choice"]["candidate"], "os:7");
    assert_eq!(task["choice"]["manual"], false);
    assert!(std::fs::read_to_string(bench.sidecar("fr"))
        .unwrap()
        .contains("Bonjour"));
    assert_eq!(later.subtitle_status(false).await.unwrap()["remaining"], 19);

    // The video file disappears: only the user can fix that, and the task says so.
    let mut lost = bench.job("lost");
    lost.path = bench.root.join("Lost.mkv").to_string_lossy().into();
    bench.acquisition.save_job(&lost).unwrap();
    later
        .queue_subtitle_task(&lost, "fr", &policy, false, false)
        .unwrap();
    assert!(later
        .run_subtitle_task(&bench.acquisition, || {})
        .await
        .unwrap());
    assert_eq!(bench.task("lost:fr")["state"], "needs_attention");
    assert_eq!(bench.task("lost:fr")["reason"], "file_missing");

    // The download itself is gone: its task goes with it.
    later.put("subtitle-job","ghost:fr",&json!({"id":"ghost:fr","jobId":"ghost","language":"fr","state":"queued","nextCheckAt":0,"revision":"r"})).unwrap();
    assert!(later
        .run_subtitle_task(&bench.acquisition, || {})
        .await
        .unwrap());
    assert!(later.get("subtitle-job", "ghost:fr").unwrap().is_none());

    // Whatever goes wrong inside MoviBox, a task is never left "running".
    later.put("subtitle-job","stuck:fr",&json!({"id":"stuck:fr","jobId":"five","language":"fr","state":"queued","nextCheckAt":0,"revision":"r","createdAt":now()})).unwrap();
    let claimed = later.claim_subtitle_task().unwrap().unwrap();
    assert_eq!(claimed["id"], "stuck:fr");
    assert_eq!(bench.task("stuck:fr")["state"], "running");
    later
        .settle_subtitle_task(claimed, Err("Database unavailable".into()))
        .unwrap();
    let stuck = bench.task("stuck:fr");
    assert_eq!(stuck["state"], "retrying");
    assert!(stuck["nextCheckAt"].as_i64().unwrap() > now());
}

#[test]
fn the_pile_has_ways_out_and_what_was_dismissed_stays_away() {
    let bench = Bench::new();
    let mut job = bench.job("six");
    let old = now() - 31 * DAY;
    let put = |id: &str, task: Value| {
        let mut task = task;
        task["id"] = json!(id);
        task["language"] = json!(id.rsplit(':').next());
        task["revision"] = json!("r");
        bench.runtime.put("subtitle-job", id, &task).unwrap();
    };
    // Left "needing attention" by an earlier version, for reasons nobody can act on.
    put(
        "six:fr",
        json!({"jobId":"six","state":"needs_attention","reason":"no_safe_match","attempts":4}),
    );
    put(
        "six:de",
        json!({"jobId":"six","state":"needs_attention","reason":"no_match","attempts":4}),
    );
    put(
        "six:en",
        json!({"jobId":"six","state":"needs_attention","reason":"authentication"}),
    );
    put(
        "six:es",
        json!({"jobId":"six","state":"not_found","reason":"no_match","createdAt":old,"updatedAt":old}),
    );
    put(
        "six:it",
        json!({"jobId":"six","state":"running","claimedAt":now(),"createdAt":now(),"updatedAt":now()}),
    );
    put(
        "gone:fr",
        json!({"jobId":"gone","state":"needs_attention","reason":"no_match"}),
    );
    bench
        .runtime
        .tidy_subtitle_tasks(&bench.acquisition, true)
        .unwrap();
    // They get one fresh look, spread out so the sources are not asked all at once.
    let (french, german) = (bench.task("six:fr"), bench.task("six:de"));
    assert_eq!(
        (&french["state"], &german["state"]),
        (&json!("waiting"), &json!("waiting"))
    );
    assert_eq!(french["attempts"], 0);
    let gap = french["nextCheckAt"].as_i64().unwrap() - german["nextCheckAt"].as_i64().unwrap();
    assert!((29_000..=31_000).contains(&gap.abs()), "{gap}");
    // What the user can fix stays where they will see it.
    assert_eq!(bench.task("six:en")["state"], "needs_attention");
    // A month without change, a restart, and a download that no longer exists.
    assert_eq!(bench.task("six:es")["state"], "dismissed");
    assert_eq!(bench.task("six:it")["state"], "queued");
    assert!(bench
        .runtime
        .get("subtitle-job", "gone:fr")
        .unwrap()
        .is_none());

    // Dismissed tasks are out of sight, and the next start does not bring them back.
    let shown = bench.runtime.subtitle_tasks().unwrap();
    assert_eq!(shown.len(), 4);
    assert!(shown.iter().all(|task| task["id"] != "six:es"));
    let policy = json!({"enabled":true,"languages":["es","ko"],"addons":true});
    job.source_context = json!({"subtitlePolicy":policy});
    bench.runtime.schedule_subtitles(&job).unwrap();
    assert_eq!(bench.task("six:es")["state"], "dismissed");
    assert_eq!(bench.task("six:ko")["state"], "queued");

    // Dismissing one or many, including a search that is running.
    let result = bench
        .runtime
        .dismiss_subtitles(&json!({"ids":["six:fr","six:de","six:it","unknown"],"id":"six:en"}))
        .unwrap();
    assert_eq!(result["dismissed"], 4);
    assert_eq!(bench.runtime.subtitle_tasks().unwrap().len(), 1);
    assert!(bench.runtime.dismiss_subtitles(&json!({})).is_err());

    // Only an explicit request brings a dismissed task back.
    assert!(!bench
        .runtime
        .queue_subtitle_task(&job, "fr", &policy, false, false)
        .unwrap());
    assert!(bench
        .runtime
        .queue_subtitle_task(&job, "fr", &policy, true, false)
        .unwrap());
    assert_eq!(bench.task("six:fr")["state"], "queued");

    // Removing the video from Library puts its unfinished tasks away.
    bench
        .runtime
        .put("hidden-library", "six", &json!(true))
        .unwrap();
    bench
        .runtime
        .tidy_subtitle_tasks(&bench.acquisition, false)
        .unwrap();
    assert_eq!(bench.task("six:fr")["state"], "dismissed");
    assert_eq!(bench.task("six:ko")["state"], "dismissed");

    // Retrying looks again now, with a new two weeks ahead and the current settings.
    put(
        "six:pt",
        json!({"jobId":"six","state":"not_found","reason":"no_match","createdAt":old,"updatedAt":now(),"policy":{"exactOnly":true,"ruleId":"rule"}}),
    );
    bench.runtime.retry_subtitles("six:pt").unwrap();
    let retried = bench.task("six:pt");
    assert_eq!(retried["state"], "queued");
    assert_eq!(retried["policy"]["exactOnly"], false);
    assert_eq!(retried["policy"]["hearingImpaired"], "avoid");
    assert_eq!(retried["policy"]["ruleId"], "rule");
    assert!(retried["createdAt"].as_i64().unwrap() > old);
}

#[tokio::test]
async fn find_subtitles_says_what_is_missing_before_anything_is_queued() {
    let bench = Bench::new();
    bench.job("eight");
    let request = json!({"target":"job","id":"eight","languages":["French"]});

    // A fresh install: nothing to ask. The next step is stated, and no task is created.
    let nothing = bench
        .runtime
        .search_subtitles(&bench.acquisition, &request)
        .await
        .unwrap();
    assert_eq!(nothing["ready"], false);
    assert_eq!(nothing["problems"][0]["code"], "no_source");
    assert_eq!(nothing["account"]["state"], "disconnected");
    assert_eq!(nothing["languages"][0]["name"], "French");
    let refused = bench
        .runtime
        .find_subtitles(&bench.acquisition, &request)
        .unwrap_err();
    assert!(refused.starts_with("No subtitle source is connected"));
    assert!(bench.runtime.list("subtitle-job").unwrap().is_empty());

    // The file was moved away.
    std::fs::remove_file(&bench.video).unwrap();
    let missing = bench
        .runtime
        .search_subtitles(&bench.acquisition, &request)
        .await
        .unwrap();
    assert_eq!(missing["video"]["missing"], true);
    assert_eq!(missing["problems"][0]["code"], "file_missing");

    // Located again in Library: the search follows it there.
    let moved = bench.root.join("Moved.mkv");
    std::fs::write(&moved, vec![0u8; 131072]).unwrap();
    bench
        .runtime
        .put("library", "eight", &json!({"id":"eight","path":moved}))
        .unwrap();
    let located = bench
        .runtime
        .search_subtitles(&bench.acquisition, &request)
        .await
        .unwrap();
    assert_eq!(located["video"]["file"], "Moved.mkv");
    assert_eq!(located["video"]["missing"], false);

    // A download still in progress has no file to find subtitles for.
    let mut running = bench.job("nine");
    running.status = "downloading".into();
    bench.acquisition.save_job(&running).unwrap();
    let early = bench
        .runtime
        .search_subtitles(
            &bench.acquisition,
            &json!({"target":"job","id":"nine","languages":["fr"]}),
        )
        .await
        .unwrap_err();
    assert!(early.contains("once the download has finished"));
}

#[tokio::test]
async fn the_user_sees_candidates_picks_one_and_replaces_it_through_the_trash() {
    let bench = Bench::new();
    let files = serve(|hit| match hit.path.as_str() {
        "/latin1.srt" => reply(
            200,
            b"1\n00:00:00,000 --> 00:00:01,000\nD\xe9j\xe0 vu\n".to_vec(),
        ),
        _ => reply(200, SRT),
    })
    .await;
    let api = serve({
        let files = files.clone();
        move |hit| match hit.path.as_str() {
            "/api/v1/subtitles" => data(json!({"data":[
                listing(1, "Show.S01E02.HDTV.x264-LOL", json!({"download_count":900})),
                listing(2, RELEASE, json!({"hearing_impaired":true})),
                listing(3, "Show.S01E02.WEB.x264-MT", json!({"ai_translated":true})),
                listing(4, RELEASE, json!({"language":"en"})),
            ]})),
            "/api/v1/download" => data(json!({"link":format!("{files}/os.srt"),"remaining":4})),
            _ => reply(404, ""),
        }
    })
    .await;
    let addon = serve(move |_| {
        data(json!({"subtitles":[
            {"lang":"fre","url":format!("{files}/latin1.srt?token=private"),"SubEncoding":"CP1252"},
        ]}))
    })
    .await;
    connect(&bench.runtime, &api, json!({"key":"fixture-key"}));
    bench.addon("subs", "Owned subtitles", &addon);
    bench.job("seven");
    let request = json!({"target":"job","id":"seven","languages":["French","English"]});
    let search = || async {
        bench
            .runtime
            .search_subtitles(&bench.acquisition, &request)
            .await
            .unwrap()
    };
    let save = |candidate: &str, replace: bool| {
        let input = json!({"target":"job","id":"seven","language":"fr","candidate":candidate,"replace":replace});
        let (runtime, acquisition) = (bench.runtime.clone(), bench.acquisition.clone());
        async move { runtime.save_subtitle(&acquisition, &input).await }
    };

    let found = search().await;
    assert_eq!(found["ready"], true);
    // Whether this computer has ffprobe is the only thing that may be noted here.
    let noted = found["problems"].as_array().unwrap();
    assert!(noted.iter().all(|problem| problem["code"] == "no_probe"));
    let sources = found["sources"].as_array().unwrap();
    assert_eq!(sources.len(), 2);
    assert!(sources.iter().all(|source| source["state"] == "ok"));
    // An add-on's address can hold a private token: it never leaves the native side.
    assert!(!found.to_string().contains("token=private"));
    let french = &found["languages"][0];
    assert_eq!(french["current"], Value::Null);
    let rows: Vec<(&str, &str)> = french["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| (c["id"].as_str().unwrap(), c["match"].as_str().unwrap()))
        .collect();
    // Same release first even though it is for the hearing impaired; one that says nothing about
    // its release before one cut from another kind of source; the machine translation last.
    assert_eq!(rows[0], ("os:2", "release"));
    assert_eq!(rows[2], ("os:1", "title"));
    assert_eq!(rows[3], ("os:3", "title"));
    assert_eq!(french["candidates"][0]["hearingImpaired"], true);
    assert_eq!(french["candidates"][3]["machineTranslated"], true);
    let from_addon = french["candidates"][1].clone();
    assert_eq!(from_addon["origin"]["name"], "Owned subtitles");
    assert_eq!(found["languages"][1]["candidates"][0]["id"], "os:4");

    // "Use this": the add-on's subtitle is not UTF-8 and is converted on the way in.
    let key = from_addon["id"].as_str().unwrap().to_owned();
    let saved = save(&key, false).await.unwrap();
    assert_eq!(saved["convertedFrom"], "windows-1252");
    assert!(std::fs::read_to_string(bench.sidecar("fr"))
        .unwrap()
        .contains("Déjà vu"));
    let task = bench.task("seven:fr");
    assert_eq!(task["state"], "done");
    assert_eq!(task["choice"]["manual"], true);

    // A second choice never overwrites silently.
    let kept = save("os:2", false).await.unwrap_err();
    assert!(kept.contains("already saved"));
    assert!(std::fs::read_to_string(bench.sidecar("fr"))
        .unwrap()
        .contains("Déjà vu"));

    // "Try another": the old file goes to the Trash (set aside, in tests) and is remembered.
    let replaced = save("os:2", true).await.unwrap();
    assert_eq!(replaced["replaced"], true);
    assert!(std::fs::read_to_string(bench.sidecar("fr"))
        .unwrap()
        .contains("Bonjour"));
    assert!(
        std::fs::read_to_string(bench.video.with_extension("fr.trashed"))
            .unwrap()
            .contains("Déjà vu")
    );
    let task = bench.task("seven:fr");
    assert_eq!(task["choice"]["candidate"], "os:2");
    assert_eq!(task["rejected"], json!([key]));

    let again = search().await;
    let french = &again["languages"][0];
    assert_eq!(french["current"]["origin"], "OpenSubtitles");
    assert_eq!(french["current"]["match"], "release");
    assert_eq!(french["candidates"][0]["current"], true);
    let last = french["candidates"].as_array().unwrap().last().unwrap();
    assert_eq!((&last["id"], &last["tried"]), (&json!(key), &json!(true)));

    // A choice that is no longer on offer is refused with what to do.
    let stale = save("os:99", true).await.unwrap_err();
    assert!(stale.contains("Search again"));

    // "Remove": to the Trash as well, and nothing looks for another until asked.
    let request = json!({"target":"job","id":"seven","language":"fr"});
    bench
        .runtime
        .remove_subtitle(&bench.acquisition, &request)
        .unwrap();
    assert!(!bench.sidecar("fr").exists());
    assert_eq!(bench.task("seven:fr")["state"], "dismissed");
    assert!(bench
        .runtime
        .remove_subtitle(&bench.acquisition, &request)
        .is_err());

    // "Import file…": a file from this computer, converted the same way.
    let local = bench.root.join("mine.srt");
    std::fs::write(
        &local,
        b"1\n00:00:00,000 --> 00:00:01,000\nGar\xe7on\n".to_vec(),
    )
    .unwrap();
    let imported = bench
        .runtime
        .import_subtitle(
            &bench.acquisition,
            &json!({"target":"job","id":"seven","language":"French","path":local}),
        )
        .unwrap();
    assert_eq!(imported["convertedFrom"], "windows-1252");
    assert!(std::fs::read_to_string(bench.sidecar("fr"))
        .unwrap()
        .contains("Garçon"));
    assert_eq!(bench.task("seven:fr")["state"], "done");
    assert_eq!(bench.task("seven:fr")["choice"]["origin"], "Imported file");
    // The older form, naming the task, still works and still never overwrites.
    let older = bench
        .runtime
        .import_subtitle(&bench.acquisition, &json!({"id":"seven:fr","path":local}))
        .unwrap_err();
    assert!(older.contains("already saved"));
}
