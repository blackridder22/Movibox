//! Asks the user's Plex or Jellyfin server to rescan its libraries after downloads finish.
//! The token lives only in the OS credential store, and is only sent, in a header, to the
//! address it was saved with: never in a URL, document, log or reply.
use super::{flag, now, requests::RequestError, strv, Runtime};
use reqwest::{
    header::{HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_LENGTH},
    Method, Response,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::time::Instant;

const DOCUMENT: (&str, &str) = ("media-server", "connection");
const BODY_LIMIT: usize = 4 * 1024 * 1024;

// Not the shared client: that one follows redirects, honors proxies and looks names up without
// the system resolver, which is the only one that knows home names such as "nas.local".
static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    let builder = reqwest::Client::builder()
        .user_agent(concat!("MoviBox/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy();
    // A phone build has no other resolver to turn off.
    #[cfg(desktop)]
    let builder = builder.no_hickory_dns();
    builder
        .pool_max_idle_per_host(0)
        .build()
        .expect("HTTP client")
});

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Plex,
    Jellyfin,
}
impl Kind {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "plex" => Ok(Self::Plex),
            "jellyfin" => Ok(Self::Jellyfin),
            _ => Err("Choose Plex or Jellyfin".into()),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Plex => "Plex",
            Self::Jellyfin => "Jellyfin",
        }
    }
    fn secret(self) -> &'static str {
        match self {
            Self::Plex => "token",
            Self::Jellyfin => "API key",
        }
    }
}

// No Debug: this must never be printable. The address is part of the secret so that a changed
// document can never send the token to another host.
#[derive(Clone, Serialize, Deserialize)]
struct Credential {
    kind: Kind,
    url: String,
    token: String,
}

#[derive(Clone, Copy)]
struct Timing {
    /// How long no other download may finish before the refresh is sent.
    quiet: Duration,
    /// The longest a steady stream of finished downloads can hold the refresh back.
    cap: Duration,
    retry: Duration,
}

struct Pending {
    first: Instant,
    last: Instant,
}

#[derive(Clone)]
pub(super) struct Session {
    pending: Arc<Mutex<Option<Pending>>>,
    /// Serializes changes to the saved connection and its secret.
    connection: Arc<Mutex<()>>,
    timing: Timing,
    /// Tests keep the secret in memory and never touch the developer's credential store.
    #[cfg(test)]
    stored: Arc<Mutex<Option<Vec<u8>>>>,
}
impl Default for Session {
    fn default() -> Self {
        Self {
            pending: Arc::default(),
            connection: Arc::default(),
            timing: Timing {
                quiet: Duration::from_secs(30),
                cap: Duration::from_secs(5 * 60),
                retry: Duration::from_secs(10),
            },
            #[cfg(test)]
            stored: Arc::default(),
        }
    }
}

#[cfg(not(test))]
impl Session {
    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new("app.movibox.backend", "media-server")
            .map_err(|_| "Credential store unavailable".into())
    }
    fn read_secret(&self) -> Result<Option<Vec<u8>>, String> {
        match Self::entry()?.get_secret() {
            Ok(raw) => Ok(Some(raw)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("Could not read the media server sign-in".into()),
        }
    }
    fn write_secret(&self, raw: &[u8]) -> Result<(), String> {
        Self::entry()?
            .set_secret(raw)
            .map_err(|_| "Could not save the media server sign-in".into())
    }
    fn delete_secret(&self) -> Result<(), String> {
        match Self::entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Could not remove the media server sign-in".into()),
        }
    }
}
#[cfg(test)]
impl Session {
    fn read_secret(&self) -> Result<Option<Vec<u8>>, String> {
        Ok(self.stored.lock().unwrap().clone())
    }
    fn write_secret(&self, raw: &[u8]) -> Result<(), String> {
        *self.stored.lock().unwrap() = Some(raw.to_vec());
        Ok(())
    }
    fn delete_secret(&self) -> Result<(), String> {
        *self.stored.lock().unwrap() = None;
        Ok(())
    }
}

/// Accepts what people copy from the browser: the page path, query and fragment are dropped.
fn server_url(raw: &str) -> Result<String, String> {
    let url = url::Url::parse(raw.trim())
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
        .ok_or("Enter the full address, starting with http:// or https://")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Leave the user name and password out of the address".into());
    }
    let path = url
        .path()
        .split('/')
        .filter(|part| !part.is_empty())
        .take_while(|part| *part != "web")
        .fold(String::new(), |path, part| path + "/" + part);
    Ok(format!("{}{path}", url.origin().ascii_serialization()))
}
fn valid_token(value: &str) -> bool {
    (8..=2048).contains(&value.len())
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.~".contains(c))
}

fn unlike(kind: Kind) -> RequestError {
    RequestError::terminal(&format!(
        "This address does not answer like a {} server. Check the address and port",
        kind.name()
    ))
}
fn refused(kind: Kind, status: u16) -> RequestError {
    let (name, secret) = (kind.name(), kind.secret());
    let message = match status {
        401 => format!("{name} did not accept the {secret}"),
        403 => format!("{name} did not allow this. Use the {secret} of the server's owner"),
        300..=399 => format!("{name} redirected to another address. Enter that address instead"),
        503 => format!("{name} is starting or busy. Try again shortly"),
        _ => format!("{name} returned HTTP {status}"),
    };
    RequestError {
        status: Some(status),
        terminal: status < 500,
        ..RequestError::terminal(&message)
    }
}

async fn call(
    server: &Credential,
    method: Method,
    path: &str,
    signed: bool,
) -> Result<Response, RequestError> {
    let mut request = CLIENT
        .request(method.clone(), format!("{}{path}", server.url))
        .header(ACCEPT, "application/json");
    if method == Method::POST {
        request = request.header(CONTENT_LENGTH, 0);
    }
    if server.kind == Kind::Plex {
        request = request
            .header("x-plex-product", "MoviBox")
            .header("x-plex-client-identifier", "app.movibox");
    }
    if signed {
        let (name, value) = match server.kind {
            Kind::Plex => ("x-plex-token", server.token.clone()),
            Kind::Jellyfin => (
                AUTHORIZATION.as_str(),
                format!("MediaBrowser Token=\"{}\"", server.token),
            ),
        };
        let mut value = HeaderValue::from_str(&value)
            .map_err(|_| RequestError::terminal("The saved sign-in is not valid"))?;
        value.set_sensitive(true);
        request = request.header(name, value);
    }
    let name = server.kind.name();
    let response = request.send().await.map_err(|error| RequestError {
        terminal: false,
        ..RequestError::terminal(&if error.is_timeout() {
            format!("{name} did not answer in time")
        } else if server.url.starts_with("https:") {
            format!("{name} could not be reached, or its certificate is not trusted here")
        } else {
            format!("{name} could not be reached. Check that the server is running")
        })
    })?;
    if response.status().is_success() {
        Ok(response)
    } else {
        Err(refused(server.kind, response.status().as_u16()))
    }
}
async fn read(server: &Credential, path: &str, signed: bool) -> Result<Value, RequestError> {
    let mut response = call(server, Method::GET, path, signed).await?;
    let mut body = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| unlike(server.kind))? {
        if body.len() + part.len() > BODY_LIMIT {
            return Err(unlike(server.kind));
        }
        body.extend_from_slice(&part);
    }
    serde_json::from_slice(&body).map_err(|_| unlike(server.kind))
}

/// Returns the server's name. The token is only sent once the address has answered as the kind
/// of server the user chose.
async fn verify(server: &Credential) -> Result<String, RequestError> {
    let path = match server.kind {
        Kind::Plex => "/identity",
        Kind::Jellyfin => "/System/Info/Public",
    };
    let public = read(server, path, false)
        .await
        .map_err(|error| match error.status {
            Some(400..=499) => unlike(server.kind),
            _ => error,
        })?;
    let name = match server.kind {
        Kind::Plex => {
            if strv(&public["MediaContainer"], "machineIdentifier").is_empty() {
                return Err(unlike(server.kind));
            }
            let root = read(server, "/", true).await?;
            strv(&root["MediaContainer"], "friendlyName").to_owned()
        }
        Kind::Jellyfin => {
            if !strv(&public, "ProductName").contains("Jellyfin") {
                return Err(unlike(server.kind));
            }
            // Needs the same administrator rights as the library scan.
            call(server, Method::GET, "/Library/PhysicalPaths", true).await?;
            strv(&public, "ServerName").to_owned()
        }
    };
    Ok(name.trim().chars().take(80).collect())
}

/// Starts a scan of every movie and TV library. Neither server waits for the scan to finish.
async fn scan(server: &Credential) -> Result<(), RequestError> {
    if server.kind == Kind::Jellyfin {
        call(server, Method::POST, "/Library/Refresh", true).await?;
        return Ok(());
    }
    let reply = read(server, "/library/sections/all", true).await?;
    let sections = reply["MediaContainer"]["Directory"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|section| matches!(strv(section, "type"), "movie" | "show"))
        .map(|section| strv(section, "key"))
        .filter(|key| !key.is_empty() && key.chars().all(|c| c.is_ascii_digit()))
        .collect::<Vec<_>>();
    if sections.is_empty() {
        return Err(RequestError::terminal(
            "Plex has no movie or TV library to refresh",
        ));
    }
    for key in sections {
        let path = format!("/library/sections/{key}/refresh");
        match call(server, Method::POST, &path, true).await {
            // POST is the documented method, but several Plex releases only answer GET here.
            Err(error) if matches!(error.status, Some(404 | 405)) => {
                call(server, Method::GET, &path, true).await?;
            }
            result => {
                result?;
            }
        }
    }
    Ok(())
}

impl Runtime {
    fn media_server(&self) -> Result<Option<Value>, String> {
        self.get(DOCUMENT.0, DOCUMENT.1)
    }
    fn media_refresh_enabled(&self) -> bool {
        matches!(self.media_server(), Ok(Some(saved)) if flag(&saved, "enabled"))
    }
    fn media_server_secret(&self) -> Result<Credential, String> {
        self.media_server
            .read_secret()?
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .ok_or("The media server sign-in is missing. Connect again in Settings".into())
    }
    pub(super) fn media_server_status(&self) -> Result<Value, String> {
        Ok(match self.media_server()? {
            Some(saved) => json!({
                "connected": true,
                "kind": saved["kind"],
                "url": saved["url"],
                "name": saved["name"],
                "enabled": flag(&saved, "enabled"),
                "lastRefreshAt": saved["lastRefreshAt"],
                "lastRefreshError": saved["lastRefreshError"],
            }),
            None => json!({ "connected": false }),
        })
    }

    pub(super) async fn connect_media_server(&self, input: &Value) -> Result<Value, String> {
        let kind = Kind::parse(strv(input, "kind"))?;
        let server = Credential {
            kind,
            url: server_url(strv(input, "url"))?,
            token: strv(input, "token").trim().into(),
        };
        if !valid_token(&server.token) {
            return Err(format!("Check the {} {}", kind.name(), kind.secret()));
        }
        let name = verify(&server).await.map_err(|error| error.message)?;
        let raw =
            serde_json::to_vec(&server).map_err(|_| "Could not save the media server sign-in")?;
        {
            let _guard = self.media_server_guard()?;
            let enabled = self.media_server()?.is_none_or(|old| flag(&old, "enabled"));
            self.media_server.write_secret(&raw)?;
            self.put(
                DOCUMENT.0,
                DOCUMENT.1,
                &json!({"kind":kind,"url":server.url,"name":name,"enabled":enabled}),
            )?;
        }
        self.log(
            "info",
            "media-server",
            &format!("{} connected", kind.name()),
            None,
        )?;
        self.media_server_status()
    }
    pub(super) fn disconnect_media_server(&self) -> Result<Value, String> {
        let _guard = self.media_server_guard()?;
        self.media_server.delete_secret()?;
        self.remove(DOCUMENT.0, DOCUMENT.1)?;
        self.media_server_status()
    }
    pub(super) fn toggle_media_server(&self, enabled: bool) -> Result<Value, String> {
        self.change_media_server(|saved| saved["enabled"] = json!(enabled))?;
        self.media_server_status()
    }
    fn media_server_guard(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.media_server
            .connection
            .lock()
            .map_err(|_| "Media server settings unavailable".into())
    }
    /// Does nothing once disconnected, so a refresh that ends late cannot bring the server back.
    fn change_media_server(&self, change: impl FnOnce(&mut Value)) -> Result<(), String> {
        let _guard = self.media_server_guard()?;
        if let Some(mut saved) = self.media_server()? {
            change(&mut saved);
            self.put(DOCUMENT.0, DOCUMENT.1, &saved)?;
        }
        Ok(())
    }

    async fn try_media_refresh(&self) -> Result<(), RequestError> {
        let server = self
            .media_server_secret()
            .map_err(|message| RequestError::terminal(&message))?;
        let result = scan(&server).await;
        let _ = self.change_media_server(|saved| {
            // The user may have connected another server while this one was answering.
            if strv(saved, "url") == server.url {
                saved["lastRefreshAt"] = json!(now());
                saved["lastRefreshError"] =
                    json!(result.as_ref().err().map(|error| &error.message));
            }
        });
        result
    }
    pub(super) async fn refresh_media_server(&self) -> Result<Value, String> {
        if self.media_server()?.is_none() {
            return Err("Connect Plex or Jellyfin in Settings first".into());
        }
        self.try_media_refresh()
            .await
            .map_err(|error| error.message)?;
        self.media_server_status()
    }
    async fn refresh_after_downloads(&self) {
        for last in [false, true] {
            // Checked again each time: the user may have switched it off or disconnected.
            if !self.media_refresh_enabled() {
                return;
            }
            match self.try_media_refresh().await {
                Ok(()) => {
                    let _ = self.log(
                        "info",
                        "media-server",
                        "Media server asked to refresh its library",
                        None,
                    );
                    return;
                }
                Err(error) if last || error.terminal => {
                    let _ = self.log(
                        "warning",
                        "media-server",
                        "Media server could not be refreshed; see Settings → Media server",
                        None,
                    );
                    return;
                }
                Err(_) => tokio::time::sleep(self.media_server.timing.retry).await,
            }
        }
    }

    /// Downloads that finish close together share one refresh. The task exists only while one
    /// is waiting; a download that finishes during the refresh itself starts the next one.
    fn queue_media_refresh(&self, done: impl FnOnce() + Send + 'static) {
        let Ok(mut pending) = self.media_server.pending.lock() else {
            return;
        };
        let at = Instant::now();
        if let Some(waiting) = pending.as_mut() {
            waiting.last = at;
            return;
        }
        if !self.media_refresh_enabled() {
            return;
        }
        *pending = Some(Pending {
            first: at,
            last: at,
        });
        drop(pending);
        let runtime = self.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(due) = runtime.media_refresh_due() {
                tokio::time::sleep_until(due).await;
            }
            runtime.refresh_after_downloads().await;
            done();
        });
    }
    /// When the waiting refresh may be sent, or nothing (and no longer waiting) once it is time.
    fn media_refresh_due(&self) -> Option<Instant> {
        let timing = self.media_server.timing;
        let mut pending = self.media_server.pending.lock().ok()?;
        let due = pending
            .as_ref()
            .map(|waiting| (waiting.last + timing.quiet).min(waiting.first + timing.cap))?;
        if due > Instant::now() {
            return Some(due);
        }
        *pending = None;
        None
    }
}

/// Called once for each download that finishes. Never waits and never fails.
pub(super) fn download_finished(app: &AppHandle, runtime: &Runtime) {
    let app = app.clone();
    runtime.queue_media_refresh(move || {
        let _ = app.emit("movibox://media-server-changed", ());
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::moviebox::tests::test_runtime;
    use axum::{
        extract::State,
        http::{HeaderMap, Method, StatusCode, Uri},
        response::IntoResponse,
        Json, Router,
    };
    use std::path::Path;

    const TOKEN: &str = "secret-token-1234";

    struct Request {
        line: String,
        plex: Option<String>,
        jellyfin: Option<String>,
        length: Option<String>,
    }
    type Seen = Arc<Mutex<Vec<Request>>>;
    type Answer = fn(&str) -> (u16, Value);
    struct Server {
        url: String,
        seen: Seen,
        task: tokio::task::JoinHandle<()>,
    }
    impl Drop for Server {
        fn drop(&mut self) {
            self.task.abort();
        }
    }
    impl Server {
        fn lines(&self) -> Vec<String> {
            let seen = self.seen.lock().unwrap();
            seen.iter().map(|request| request.line.clone()).collect()
        }
        fn count(&self, line: &str) -> usize {
            self.lines().iter().filter(|seen| *seen == line).count()
        }
    }

    async fn serve(answer: Answer) -> Server {
        async fn handle(
            State((seen, answer)): State<(Seen, Answer)>,
            method: Method,
            uri: Uri,
            headers: HeaderMap,
        ) -> impl IntoResponse {
            let header = |name: &str| {
                headers
                    .get(name)
                    .map(|value| value.to_str().unwrap().to_owned())
            };
            let line = format!("{method} {uri}");
            let (status, body) = answer(&line);
            seen.lock().unwrap().push(Request {
                line,
                plex: header("x-plex-token"),
                jellyfin: header("authorization"),
                length: header("content-length"),
            });
            let location = body["location"].as_str().unwrap_or("").to_owned();
            (
                StatusCode::from_u16(status).unwrap(),
                [("location", location)],
                Json(body),
            )
        }
        let seen = Seen::default();
        let app = Router::new()
            .fallback(handle)
            .with_state((seen.clone(), answer));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Server { url, seen, task }
    }
    fn plex(line: &str) -> (u16, Value) {
        match line {
            "GET /identity" => (200, json!({"MediaContainer":{"machineIdentifier":"abc"}})),
            "GET /" => (
                200,
                json!({"MediaContainer":{"friendlyName":"Living room"}}),
            ),
            "GET /library/sections/all" => (
                200,
                json!({"MediaContainer":{"Directory":[
                    {"key":"1","type":"movie"},{"key":"2","type":"show"},
                    {"key":"3","type":"artist"},{"key":"../4","type":"movie"}]}}),
            ),
            "POST /library/sections/1/refresh" | "POST /library/sections/2/refresh" => {
                (200, Value::Null)
            }
            _ => (404, Value::Null),
        }
    }
    fn jellyfin(line: &str) -> (u16, Value) {
        match line {
            "GET /media/System/Info/Public" => (
                200,
                json!({"ServerName":"Attic","ProductName":"Jellyfin Server","Id":"abc"}),
            ),
            "GET /media/Library/PhysicalPaths" => (200, json!([])),
            "POST /media/Library/Refresh" => (204, Value::Null),
            _ => (404, Value::Null),
        }
    }
    fn runtime() -> Runtime {
        let mut runtime = test_runtime(Path::new(":memory:"));
        runtime.media_server.timing = Timing {
            quiet: Duration::from_millis(150),
            cap: Duration::from_secs(10),
            retry: Duration::from_millis(20),
        };
        runtime
    }
    async fn connect(runtime: &Runtime, kind: &str, url: &str) -> Result<Value, String> {
        runtime
            .connect_media_server(&json!({"kind":kind,"url":url,"token":TOKEN}))
            .await
    }
    /// Queues one refresh per name and waits for the shared one to end.
    async fn finish_downloads(runtime: &Runtime, count: usize) {
        let (done, finished) = tokio::sync::oneshot::channel();
        let mut done = Some(done);
        for _ in 0..count {
            let done = done.take();
            runtime.queue_media_refresh(move || {
                if let Some(done) = done {
                    let _ = done.send(());
                }
            });
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        tokio::time::timeout(Duration::from_secs(5), finished)
            .await
            .unwrap()
            .unwrap();
    }
    fn everything_saved(runtime: &Runtime) -> String {
        format!(
            "{}{:?}{}{:?}",
            runtime.prefs().unwrap(),
            runtime.media_server().unwrap(),
            runtime.media_server_status().unwrap(),
            runtime.logs(None).unwrap()
        )
    }

    #[tokio::test]
    async fn plex_scans_each_video_library_with_the_token_in_a_header() {
        let server = serve(plex).await;
        let runtime = runtime();
        let pasted = format!("{}/web/index.html?X-Plex-Token=pasted#!/home", server.url);
        let status = connect(&runtime, "plex", &pasted).await.unwrap();
        assert_eq!(status["name"], "Living room");
        assert_eq!(status["url"], server.url);
        assert_eq!(status["enabled"], true);
        let status = runtime.refresh_media_server().await.unwrap();
        assert!(status["lastRefreshAt"].is_i64());
        assert!(status["lastRefreshError"].is_null());
        assert_eq!(
            server.lines(),
            [
                "GET /identity",
                "GET /",
                "GET /library/sections/all",
                "POST /library/sections/1/refresh",
                "POST /library/sections/2/refresh"
            ]
        );
        let seen = server.seen.lock().unwrap();
        // The first request only finds out what is listening there.
        assert!(seen[0].plex.is_none());
        assert!(seen[1..].iter().all(|r| r.plex.as_deref() == Some(TOKEN)));
        assert!(seen.iter().all(|r| r.jellyfin.is_none()));
        assert_eq!(seen[3].length.as_deref(), Some("0"));
        assert!(!everything_saved(&runtime).contains(TOKEN));
    }
    #[tokio::test]
    async fn plex_releases_that_refuse_post_are_asked_with_get() {
        let server = serve(|line| match line {
            "GET /library/sections/1/refresh" | "GET /library/sections/2/refresh" => {
                (200, Value::Null)
            }
            line if line.starts_with("POST") => (404, Value::Null),
            line => plex(line),
        })
        .await;
        let runtime = runtime();
        connect(&runtime, "plex", &server.url).await.unwrap();
        runtime.refresh_media_server().await.unwrap();
        assert_eq!(server.count("GET /library/sections/2/refresh"), 1);
    }
    #[tokio::test]
    async fn jellyfin_scans_behind_a_base_path_with_the_key_in_a_header() {
        let server = serve(jellyfin).await;
        let runtime = runtime();
        let status = connect(&runtime, "jellyfin", &format!("{}/media/", server.url))
            .await
            .unwrap();
        assert_eq!(status["name"], "Attic");
        runtime.refresh_media_server().await.unwrap();
        assert_eq!(
            server.lines(),
            [
                "GET /media/System/Info/Public",
                "GET /media/Library/PhysicalPaths",
                "POST /media/Library/Refresh"
            ]
        );
        let seen = server.seen.lock().unwrap();
        assert!(seen[0].jellyfin.is_none());
        let expected = format!("MediaBrowser Token=\"{TOKEN}\"");
        assert!(seen[1..]
            .iter()
            .all(|r| r.jellyfin.as_deref() == Some(&expected)));
        assert!(!everything_saved(&runtime).contains(TOKEN));
    }
    #[tokio::test]
    async fn ten_finished_downloads_share_one_refresh_and_a_later_one_gets_its_own() {
        let server = serve(jellyfin).await;
        let runtime = runtime();
        connect(&runtime, "jellyfin", &format!("{}/media", server.url))
            .await
            .unwrap();
        finish_downloads(&runtime, 10).await;
        assert_eq!(server.count("POST /media/Library/Refresh"), 1);
        assert!(runtime.media_server.pending.lock().unwrap().is_none());
        finish_downloads(&runtime, 1).await;
        assert_eq!(server.count("POST /media/Library/Refresh"), 2);
    }
    #[tokio::test]
    async fn a_steady_stream_of_downloads_cannot_hold_the_refresh_back_forever() {
        let mut runtime = runtime();
        runtime.media_server.timing.cap = Duration::from_millis(200);
        let first = Instant::now();
        *runtime.media_server.pending.lock().unwrap() = Some(Pending {
            first,
            last: first + Duration::from_millis(190),
        });
        assert_eq!(
            runtime.media_refresh_due(),
            Some(first + Duration::from_millis(200))
        );
        tokio::time::sleep(Duration::from_millis(210)).await;
        assert_eq!(runtime.media_refresh_due(), None);
        assert!(runtime.media_server.pending.lock().unwrap().is_none());
    }
    #[tokio::test]
    async fn a_failing_server_is_tried_twice_then_reported_once() {
        let server = serve(|line| match line {
            "POST /media/Library/Refresh" => (500, json!({"detail":TOKEN})),
            line => jellyfin(line),
        })
        .await;
        let runtime = runtime();
        connect(&runtime, "jellyfin", &format!("{}/media", server.url))
            .await
            .unwrap();
        finish_downloads(&runtime, 3).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(server.count("POST /media/Library/Refresh"), 2);
        let status = runtime.media_server_status().unwrap();
        assert_eq!(status["lastRefreshError"], "Jellyfin returned HTTP 500");
        let warnings = runtime
            .logs(None)
            .unwrap()
            .into_iter()
            .filter(|row| row["level"] == "warning")
            .collect::<Vec<_>>();
        assert_eq!(warnings.len(), 1);
        let logs = format!("{:?}", runtime.logs(None).unwrap());
        assert!(!logs.contains(&server.url) && !logs.contains(TOKEN));
    }
    #[tokio::test]
    async fn a_refused_token_is_not_retried_or_saved() {
        let server = serve(|line| match line {
            "GET /" => (401, Value::Null),
            line => plex(line),
        })
        .await;
        let runtime = runtime();
        assert_eq!(
            connect(&runtime, "plex", &server.url).await.unwrap_err(),
            "Plex did not accept the token"
        );
        assert!(runtime.media_server.stored.lock().unwrap().is_none());
        assert_eq!(runtime.media_server_status().unwrap()["connected"], false);
        // Nothing is connected, so a finished download starts nothing.
        runtime.queue_media_refresh(|| panic!("no refresh is due"));
        assert!(runtime.media_server.pending.lock().unwrap().is_none());
    }
    #[tokio::test]
    async fn the_token_is_never_sent_to_another_kind_of_server_or_through_a_redirect() {
        let runtime = runtime();
        let wrong = serve(jellyfin).await;
        assert!(connect(&runtime, "plex", &wrong.url)
            .await
            .unwrap_err()
            .contains("does not answer like a Plex server"));
        assert_eq!(wrong.lines(), ["GET /identity"]);

        static TARGET: Mutex<String> = Mutex::new(String::new());
        let other = serve(plex).await;
        *TARGET.lock().unwrap() = other.url.clone();
        let server = serve(|line| match line {
            "GET /" => (302, json!({"location":*TARGET.lock().unwrap()})),
            line => plex(line),
        })
        .await;
        assert!(connect(&runtime, "plex", &server.url)
            .await
            .unwrap_err()
            .contains("redirected"));
        assert!(other.lines().is_empty());
    }
    #[tokio::test]
    async fn switching_off_or_disconnecting_stops_a_waiting_refresh() {
        let server = serve(jellyfin).await;
        let runtime = runtime();
        let url = format!("{}/media", server.url);
        connect(&runtime, "jellyfin", &url).await.unwrap();
        runtime.toggle_media_server(false).unwrap();
        runtime.queue_media_refresh(|| panic!("the switch is off"));
        assert!(runtime.media_server.pending.lock().unwrap().is_none());
        // Connecting again keeps the user's choice.
        assert_eq!(
            connect(&runtime, "jellyfin", &url).await.unwrap()["enabled"],
            false
        );
        runtime.toggle_media_server(true).unwrap();
        let (done, finished) = tokio::sync::oneshot::channel();
        runtime.queue_media_refresh(move || done.send(()).unwrap());
        assert!(runtime.media_server.stored.lock().unwrap().is_some());
        runtime.disconnect_media_server().unwrap();
        assert!(runtime.media_server.stored.lock().unwrap().is_none());
        assert_eq!(
            runtime.media_server_status().unwrap(),
            json!({"connected":false})
        );
        finished.await.unwrap();
        assert_eq!(server.count("POST /media/Library/Refresh"), 0);
        assert!(runtime.refresh_media_server().await.is_err());
        // A refresh that ends after the disconnect must not bring the connection back.
        runtime.toggle_media_server(true).unwrap();
        assert!(runtime.media_server().unwrap().is_none());
    }
    #[tokio::test]
    async fn backups_leave_the_connection_out() {
        let server = serve(plex).await;
        let runtime = runtime();
        connect(&runtime, "plex", &server.url).await.unwrap();
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("server.movibox-backup");
        runtime.export_backup(&path).unwrap();
        let backup = std::fs::read_to_string(path).unwrap();
        assert!(!backup.contains(TOKEN) && !backup.contains(&server.url));
    }
    #[test]
    fn only_web_addresses_and_header_safe_tokens_are_accepted() {
        for (raw, expected) in [
            ("http://192.168.1.10:32400", "http://192.168.1.10:32400"),
            (" http://localhost:8096/ ", "http://localhost:8096"),
            (
                "https://home.example/jellyfin/web/#/home",
                "https://home.example/jellyfin",
            ),
            ("http://[::1]:8096", "http://[::1]:8096"),
        ] {
            assert_eq!(server_url(raw).unwrap(), expected);
        }
        for raw in [
            "",
            "192.168.1.10:32400",
            "localhost:32400",
            "ftp://nas.local",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "http://user:pass@nas.local",
        ] {
            assert!(server_url(raw).is_err(), "{raw}");
        }
        assert!(valid_token(TOKEN));
        for token in ["", "short", "with space 123", "quote\"12345", "line\n12345"] {
            assert!(!valid_token(token));
        }
    }
}
