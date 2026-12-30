//! Trakt sign-in, watched-history sync and import.
//! Tokens live only in the OS credential store and in memory: never in documents, logs or replies.
use super::{
    now,
    requests::{Lane, RequestError},
    strv, Runtime,
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

const API: &str = "https://api.trakt.tv/";
// Trakt serves every OAuth route from its own host; the API host only takes data calls.
const AUTH: &str = "https://auth.trakt.tv/";
const REDIRECT_URI: &str = "urn:ietf:wg:oauth:2.0:oob";
const OUTBOX: &str = "trakt-outbox";
const OUTBOX_LIMIT: usize = 500;
const MAX_ATTEMPTS: u64 = 5;
const REFRESH_MARGIN: i64 = 10 * 60_000;
const PAGE_LIMIT: &str = "250";
const MAX_PAGES: u32 = 200;

// No Debug: this must never be printable.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Credential {
    client_id: String,
    client_secret: String,
    access_token: String,
    refresh_token: String,
    expires_at: i64,
}
impl Credential {
    fn accept(&mut self, tokens: &Value) -> Result<(), RequestError> {
        let (access, refresh) = (strv(tokens, "access_token"), strv(tokens, "refresh_token"));
        if access.is_empty() || refresh.is_empty() {
            return Err(RequestError::terminal(
                "Trakt returned an incomplete sign-in",
            ));
        }
        let seconds = tokens["expires_in"].as_i64().unwrap_or(24 * 3600).max(0);
        self.access_token = access.into();
        self.refresh_token = refresh.into();
        self.expires_at = now().saturating_add(seconds.saturating_mul(1000));
        Ok(())
    }
    /// The client secret is optional on Trakt, so it is only sent when there is one.
    fn oauth_body(&self, mut body: Value) -> Value {
        body["client_id"] = json!(self.client_id);
        if !self.client_secret.is_empty() {
            body["client_secret"] = json!(self.client_secret);
        }
        body
    }
}

struct Device {
    code: String,
    expires_at: i64,
    app: Credential,
}

#[derive(Clone, Default)]
pub(super) struct Session {
    // Refresh tokens are single-use, so refreshes are serialized behind this lock.
    credential: Arc<tokio::sync::Mutex<Option<Credential>>>,
    device: Arc<Mutex<Option<Device>>>,
    flush: Arc<tokio::sync::Mutex<()>>,
    pub(super) lists: super::trakt_lists::Lists,
}

#[cfg(not(test))]
fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("app.movibox.backend", "trakt")
        .map_err(|_| "Credential store unavailable".into())
}
#[cfg(not(test))]
fn read_credential() -> Result<Option<Credential>, String> {
    match entry()?.get_secret() {
        Ok(raw) => Ok(serde_json::from_slice(&raw).ok()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Could not read the Trakt sign-in".into()),
    }
}
#[cfg(not(test))]
fn write_credential(credential: &Credential) -> Result<(), String> {
    // Bytes, not a password string: Windows stores strings as UTF-16, halving its 2,560-byte limit.
    let raw = serde_json::to_vec(credential).map_err(|_| "Could not save Trakt sign-in")?;
    entry()?
        .set_secret(&raw)
        .map_err(|_| "Could not save Trakt sign-in".into())
}
#[cfg(not(test))]
fn delete_credential() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Could not remove Trakt sign-in".into()),
    }
}
// Tests keep the sign-in in memory and never touch the developer's credential store.
#[cfg(test)]
fn read_credential() -> Result<Option<Credential>, String> {
    Ok(None)
}
#[cfg(test)]
fn write_credential(_: &Credential) -> Result<(), String> {
    Ok(())
}
#[cfg(test)]
fn delete_credential() -> Result<(), String> {
    Ok(())
}

fn built_in() -> Option<Credential> {
    let client_id = option_env!("MOVIBOX_TRAKT_CLIENT_ID").unwrap_or("").trim();
    (!client_id.is_empty()).then(|| Credential {
        client_id: client_id.into(),
        client_secret: option_env!("MOVIBOX_TRAKT_CLIENT_SECRET")
            .unwrap_or("")
            .trim()
            .into(),
        ..Credential::default()
    })
}
fn valid_key(value: &str) -> bool {
    (8..=512).contains(&value.len()) && value.chars().all(|c| c.is_ascii_graphic())
}
fn signed_out() -> RequestError {
    RequestError {
        status: Some(401),
        ..RequestError::terminal("Connect Trakt in Settings first")
    }
}
pub(super) fn explain(error: &RequestError) -> String {
    match error.status {
        Some(401) => {
            "Trakt sign-in is missing or expired. Connect again in Settings → Trakt".into()
        }
        Some(403) => "Trakt refused this app. Check that its Client ID is active".into(),
        Some(429) => "Trakt is cooling down. Try again in a few minutes".into(),
        Some(status) if status < 500 => format!("Trakt returned HTTP {status}"),
        None if error.terminal => error.message.clone(),
        _ => "Trakt could not be reached. Try again shortly".into(),
    }
}

fn poll_state(error: &RequestError) -> (&'static str, &'static str) {
    match error.status {
        Some(400) => ("pending", ""),
        Some(404) => ("error", "Trakt no longer recognizes this code. Start again."),
        Some(409) => ("error", "This code was already used. Start again."),
        Some(410) => ("expired", "The code expired. Start again."),
        // Trakt also answers 418 when a development app is approved by an account it does not allow.
        Some(418) => (
            "denied",
            "Trakt refused the sign-in. A development app only accepts its owner and the people on its allow list.",
        ),
        Some(429) => ("slow_down", ""),
        _ if !error.terminal => ("pending", "Trakt could not be reached. Still trying."),
        _ => ("error", "Trakt could not finish the sign-in. Start again."),
    }
}

fn iso(at: i64) -> String {
    chrono::DateTime::from_timestamp_millis(at)
        .unwrap_or_default()
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
/// Trakt can store plays without a real date; those count as watched now.
pub(super) fn millis(value: &Value) -> i64 {
    value
        .as_str()
        .and_then(|raw| chrono::DateTime::parse_from_rfc3339(raw).ok())
        .map(|date| date.timestamp_millis())
        .filter(|at| *at > 0)
        .unwrap_or_else(now)
}
pub(super) fn is_imdb(id: &str) -> bool {
    id.strip_prefix("tt")
        .is_some_and(|digits| !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()))
}
fn trakt_ids(media_id: &str, media: Option<&Value>) -> Option<Value> {
    if is_imdb(media_id) {
        return Some(json!({ "imdb": media_id }));
    }
    super::tmdb::parse_id(media_id)
        .map(|(_, id)| id)
        .or_else(|| media.and_then(|item| item["tmdbId"].as_u64()))
        .map(|id| json!({ "tmdb": id }))
}
/// Trakt forbids linking to its images, so the poster comes from the host Cinemeta uses.
pub(super) fn title_media(id: &str, kind: &str, title: &Value) -> Value {
    let poster = if is_imdb(id) {
        format!("https://images.metahub.space/poster/small/{id}/img")
    } else {
        String::new()
    };
    let mut media = json!({"id":id,"title":title["title"],"aliases":[],"kind":kind,
        "year":title["year"].as_i64().map(|year|year.to_string()).unwrap_or_default(),
        "description":"","poster":poster,"genres":[],"genre":"","rating":0.0,"runtime":"","episodes":[],"catalog":"Trakt"});
    if let Some(tmdb) = title["ids"]["tmdb"].as_u64().filter(|id| *id > 0) {
        media["tmdbId"] = json!(tmdb);
    }
    media
}

type Episode = (i64, i64, i64);
fn watched_episodes(state: &Value) -> Vec<Episode> {
    state["episodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            Some((
                item["season"].as_i64()?,
                item["episode"].as_i64()?,
                item["watchedAt"].as_i64().unwrap_or_else(now),
            ))
        })
        .collect()
}
fn movie_payload(ids: &Value, watched_at: Option<i64>) -> Value {
    let mut movie = json!({ "ids": ids });
    if let Some(at) = watched_at {
        movie["watched_at"] = json!(iso(at));
    }
    json!({ "movies": [movie] })
}
fn episodes_payload(ids: &Value, episodes: &[Episode], remove: bool) -> Value {
    let mut seasons: BTreeMap<i64, Vec<Value>> = BTreeMap::new();
    for (season, number, at) in episodes {
        let mut episode = json!({ "number": number });
        if !remove {
            episode["watched_at"] = json!(iso(*at));
        }
        seasons.entry(*season).or_default().push(episode);
    }
    let seasons = seasons
        .into_iter()
        .map(|(number, episodes)| json!({"number":number,"episodes":episodes}))
        .collect::<Vec<_>>();
    json!({ "shows": [{ "ids": ids, "seasons": seasons }] })
}
/// Only real transitions are sent: Trakt records every add as another play.
fn changes(ids: &Value, before: &Value, after: &Value) -> Vec<(bool, Value)> {
    let mut result = Vec::new();
    match (
        before["movieWatchedAt"].as_i64(),
        after["movieWatchedAt"].as_i64(),
    ) {
        (None, Some(at)) => result.push((false, movie_payload(ids, Some(at)))),
        (Some(_), None) => result.push((true, movie_payload(ids, None))),
        _ => {}
    }
    let (old, new) = (watched_episodes(before), watched_episodes(after));
    let missing_from = |from: &[Episode], other: &[Episode]| {
        from.iter()
            .filter(|(s, e, _)| !other.iter().any(|(os, oe, _)| s == os && e == oe))
            .copied()
            .collect::<Vec<_>>()
    };
    let added = missing_from(&new, &old);
    if !added.is_empty() {
        result.push((false, episodes_payload(ids, &added, false)));
    }
    let removed = missing_from(&old, &new);
    if !removed.is_empty() {
        result.push((true, episodes_payload(ids, &removed, true)));
    }
    result
}

impl Runtime {
    fn trakt_url(&self, root: &str, path: &str) -> String {
        #[cfg(test)]
        if let Some(root) = &self.provider_url {
            return format!("{root}{path}");
        }
        format!("{root}{path}")
    }
    async fn trakt_oauth(&self, path: &str, body: &Value) -> Result<Value, RequestError> {
        self.requests
            .json(
                self.client.post(self.trakt_url(AUTH, path)).json(body),
                Lane::Provider,
                0,
            )
            .await
    }
    fn trakt_account(&self, connected: bool, user: Option<&str>) -> Result<(), String> {
        let mut prefs = self.prefs()?;
        prefs["traktConnected"] = json!(connected);
        if let Some(user) = user {
            prefs["traktUser"] = json!(user);
        }
        self.put("settings", "preferences", &prefs)
    }
    /// Returns a usable sign-in, refreshing it when it is about to expire or when Trakt
    /// just rejected `stale`.
    async fn trakt_session(&self, stale: Option<&str>) -> Result<Credential, RequestError> {
        let mut slot = self.trakt.credential.lock().await;
        if slot.is_none() {
            *slot = read_credential().map_err(|e| RequestError::from(e.as_str()))?;
        }
        let Some(mut current) = slot.clone().filter(|c| !c.access_token.is_empty()) else {
            return Err(signed_out());
        };
        let rejected = stale == Some(current.access_token.as_str());
        if !rejected && current.expires_at > now() + REFRESH_MARGIN {
            return Ok(current);
        }
        let body = current.oauth_body(json!({
            "refresh_token": current.refresh_token,
            "grant_type": "refresh_token",
            "redirect_uri": REDIRECT_URI,
        }));
        match self.trakt_oauth("oauth/token", &body).await {
            Ok(tokens) => {
                current.accept(&tokens)?;
                *slot = Some(current.clone());
                if write_credential(&current).is_err() {
                    let _ = self.log(
                        "warn",
                        "trakt",
                        "Refreshed Trakt sign-in could not be saved; it lasts until MoviBox closes",
                        None,
                    );
                }
                Ok(current)
            }
            Err(error) if matches!(error.status, Some(400 | 401)) => {
                // Keep the app's own keys so reconnecting does not ask for them again.
                current.access_token.clear();
                current.refresh_token.clear();
                current.expires_at = 0;
                let _ = write_credential(&current);
                *slot = Some(current);
                let _ = self.trakt_account(false, None);
                let _ = self.log(
                    "warn",
                    "trakt",
                    "Trakt sign-in expired; reconnect to send waiting changes",
                    None,
                );
                Err(signed_out())
            }
            Err(_) if !rejected && current.expires_at > now() => Ok(current),
            Err(error) => Err(error),
        }
    }
    async fn trakt_send(
        &self,
        credential: &Credential,
        method: &Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<Value, RequestError> {
        let mut request = self
            .client
            .request(method.clone(), self.trakt_url(API, path))
            .header("content-type", "application/json")
            .header("trakt-api-version", "2")
            .header("trakt-api-key", &credential.client_id)
            .bearer_auth(&credential.access_token)
            .query(query);
        if let Some(body) = body {
            request = request.json(body);
        }
        self.requests.json(request, Lane::Provider, 0).await
    }
    pub(super) async fn trakt_call(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<Value, RequestError> {
        let credential = self.trakt_session(None).await?;
        let result = self
            .trakt_send(&credential, &method, path, query, body)
            .await;
        if !matches!(&result, Err(error) if error.status == Some(401)) {
            return result;
        }
        let credential = self.trakt_session(Some(&credential.access_token)).await?;
        self.trakt_send(&credential, &method, path, query, body)
            .await
    }

    pub(super) async fn trakt_status(&self) -> Result<Value, String> {
        let prefs = self.prefs()?;
        let connected = prefs["traktConnected"] == true;
        let saved_app = !connected && {
            let slot = self.trakt.credential.lock().await;
            slot.clone()
                .or_else(|| read_credential().ok().flatten())
                .is_some_and(|c| !c.client_id.is_empty())
        };
        Ok(json!({
            "connected": connected,
            "user": strv(&prefs, "traktUser"),
            "builtIn": built_in().is_some(),
            "savedApp": saved_app,
            "outbox": self.list(OUTBOX)?.len(),
        }))
    }

    pub(super) async fn start_trakt_device(
        &self,
        client_id: &str,
        client_secret: &str,
    ) -> Result<Value, String> {
        let (client_id, client_secret) = (client_id.trim(), client_secret.trim());
        let app = if !client_id.is_empty() {
            if !valid_key(client_id) || !client_secret.is_empty() && !valid_key(client_secret) {
                return Err("Check the Client ID and Client Secret from your Trakt app".into());
            }
            Credential {
                client_id: client_id.into(),
                client_secret: client_secret.into(),
                ..Credential::default()
            }
        } else if let Some(app) = built_in() {
            app
        } else {
            let slot = self.trakt.credential.lock().await;
            let saved = match slot.clone() {
                Some(saved) => Some(saved),
                None => read_credential()?,
            }
            .filter(|c| !c.client_id.is_empty())
            .ok_or("Enter the Client ID from your Trakt app")?;
            Credential {
                client_id: saved.client_id,
                client_secret: saved.client_secret,
                ..Credential::default()
            }
        };
        let reply = self
            .trakt_oauth("oauth/device/code", &json!({"client_id": app.client_id}))
            .await
            .map_err(|error| match error.status {
                Some(400 | 401 | 403 | 404) => "Trakt did not accept this Client ID".into(),
                _ => explain(&error),
            })?;
        let (code, user_code, url) = (
            strv(&reply, "device_code"),
            strv(&reply, "user_code"),
            strv(&reply, "verification_url"),
        );
        if code.is_empty() || user_code.is_empty() || !url.starts_with("https://") {
            return Err("Trakt returned an incomplete sign-in code".into());
        }
        let expires_in = reply["expires_in"].as_i64().unwrap_or(600).clamp(30, 3600);
        let result = json!({
            "userCode": user_code,
            "verificationUrl": url,
            "expiresIn": expires_in,
            "interval": reply["interval"].as_i64().unwrap_or(5).clamp(1, 60),
        });
        *self
            .trakt
            .device
            .lock()
            .map_err(|_| "Trakt sign-in unavailable")? = Some(Device {
            code: code.into(),
            expires_at: now() + expires_in * 1000,
            app,
        });
        Ok(result)
    }

    pub(super) async fn poll_trakt_device(&self) -> Result<Value, String> {
        let pending = self
            .trakt
            .device
            .lock()
            .map_err(|_| "Trakt sign-in unavailable")?
            .as_ref()
            .map(|device| (device.code.clone(), device.expires_at, device.app.clone()));
        let Some((code, expires_at, mut app)) = pending else {
            return Ok(json!({"state":"error","message":"Start the Trakt sign-in again."}));
        };
        let outcome = if expires_at <= now() {
            Err(("expired", "The code expired. Start again."))
        } else {
            self.trakt_oauth(
                "oauth/device/token",
                &app.oauth_body(json!({ "code": code })),
            )
            .await
            .map_err(|error| poll_state(&error))
        };
        if !matches!(outcome, Err(("pending" | "slow_down", _))) {
            let mut device = self
                .trakt
                .device
                .lock()
                .map_err(|_| "Trakt sign-in unavailable")?;
            if device.as_ref().is_some_and(|current| current.code == code) {
                *device = None;
            }
        }
        let tokens = match outcome {
            Ok(tokens) => tokens,
            Err((state, message)) => return Ok(json!({"state":state,"message":message})),
        };
        app.accept(&tokens).map_err(|error| error.message)?;
        {
            let mut slot = self.trakt.credential.lock().await;
            write_credential(&app)?;
            *slot = Some(app);
        }
        let user = self
            .trakt_call(Method::GET, "users/settings", &[], None)
            .await
            .ok()
            .and_then(|settings| settings["user"]["username"].as_str().map(String::from))
            .unwrap_or_default();
        let prefs = self.prefs()?;
        let previous = strv(&prefs, "traktUser");
        if !previous.is_empty() && previous != user {
            // Waiting changes belong to the account that was signed in when they were made.
            self.clear_trakt_outbox()?;
        }
        self.trakt_account(true, Some(&user))?;
        self.log("info", "trakt", "Trakt connected", None)?;
        self.spawn_trakt_flush();
        Ok(json!({"state":"connected"}))
    }

    pub(super) async fn disconnect_trakt(&self) -> Result<(), String> {
        let saved = {
            let mut slot = self.trakt.credential.lock().await;
            let saved = slot.take().or_else(|| read_credential().ok().flatten());
            delete_credential()?;
            saved
        };
        if let Ok(mut device) = self.trakt.device.lock() {
            *device = None;
        }
        self.trakt_account(false, Some(""))?;
        if let Ok(mut lists) = self.trakt.lists.try_lock() {
            lists.clear();
        }
        self.clear_trakt_outbox()?;
        if let Some(saved) = saved.filter(|c| !c.access_token.is_empty()) {
            let body = saved.oauth_body(json!({ "token": saved.access_token }));
            let revoked = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                self.trakt_oauth("oauth/revoke", &body),
            )
            .await;
            if !matches!(revoked, Ok(Ok(_))) {
                self.log(
                    "warn",
                    "trakt",
                    "Signed out here, but Trakt did not confirm; remove MoviBox from your Trakt connected apps",
                    None,
                )?;
            }
        }
        Ok(())
    }

    fn clear_trakt_outbox(&self) -> Result<(), String> {
        for item in self.list(OUTBOX)? {
            self.remove(OUTBOX, strv(&item, "id"))?;
        }
        Ok(())
    }

    /// Saves the watched change locally, then queues it for Trakt. Trakt can never make it fail.
    pub(super) fn set_watched_and_sync(&self, input: &Value) -> Result<Value, String> {
        let before = self
            .get("watch-state", strv(input, "mediaId").trim())
            .ok()
            .flatten()
            .unwrap_or(Value::Null);
        let after = self.set_watched(input)?;
        match self.queue_trakt(&before, &after) {
            Ok(true) => self.spawn_trakt_flush(),
            Ok(false) => {}
            Err(_) => {
                let _ = self.log(
                    "warn",
                    "trakt",
                    "Watched change could not be queued for Trakt",
                    Some(strv(&after, "mediaId")),
                );
            }
        }
        Ok(after)
    }
    fn queue_trakt(&self, before: &Value, after: &Value) -> Result<bool, String> {
        let prefs = self.prefs()?;
        if prefs["traktConnected"] != true || prefs["traktSync"] == false {
            return Ok(false);
        }
        let media_id = strv(after, "mediaId");
        let media = self.get("media", media_id)?;
        let Some(ids) = trakt_ids(media_id, media.as_ref()) else {
            self.log(
                "info",
                "trakt",
                "Not sent to Trakt: this title has no IMDb or TMDB identifier",
                Some(media_id),
            )?;
            return Ok(false);
        };
        let changes = changes(&ids, before, after);
        for (remove, body) in &changes {
            let id = uuid::Uuid::new_v4().to_string();
            self.put(
                OUTBOX,
                &id,
                &json!({"id":id,"mediaId":media_id,"remove":remove,"body":body,"attempts":0,"createdAt":now()}),
            )?;
        }
        let waiting = self.list(OUTBOX)?;
        let excess = waiting.len().saturating_sub(OUTBOX_LIMIT);
        for old in waiting.iter().take(excess) {
            self.remove(OUTBOX, strv(old, "id"))?;
            self.log(
                "warn",
                "trakt",
                "Too many changes are waiting for Trakt; the oldest was dropped",
                Some(strv(old, "mediaId")),
            )?;
        }
        Ok(!changes.is_empty())
    }

    fn spawn_trakt_flush(&self) {
        let runtime = self.clone();
        tauri::async_runtime::spawn(async move {
            let _ = runtime.flush_trakt().await;
        });
    }
    /// Sends waiting changes oldest first. An outage stops the run without using up attempts;
    /// a change Trakt refuses is retried on later runs and dropped after `MAX_ATTEMPTS`.
    async fn flush_trakt(&self) -> Result<usize, String> {
        let _guard = self.trakt.flush.lock().await;
        // Later changes to a title must not overtake one that is still waiting.
        let mut held: Vec<String> = Vec::new();
        for item in self.list(OUTBOX)? {
            let id = strv(&item, "id");
            let media_id = strv(&item, "mediaId");
            if held.iter().any(|title| title == media_id) || self.get(OUTBOX, id)?.is_none() {
                continue;
            }
            let path = if item["remove"] == true {
                "sync/history/remove"
            } else {
                "sync/history"
            };
            match self
                .trakt_call(Method::POST, path, &[], Some(&item["body"]))
                .await
            {
                Ok(reply) => {
                    self.remove(OUTBOX, id)?;
                    if reply["not_found"].as_object().is_some_and(|groups| {
                        groups
                            .values()
                            .any(|group| group.as_array().is_some_and(|items| !items.is_empty()))
                    }) {
                        self.log(
                            "warn",
                            "trakt",
                            "Trakt could not match all of this title",
                            Some(media_id),
                        )?;
                    }
                }
                Err(error) if error.terminal && error.status.is_some_and(|code| code != 401) => {
                    let attempts = item["attempts"].as_u64().unwrap_or(0) + 1;
                    if attempts >= MAX_ATTEMPTS {
                        self.remove(OUTBOX, id)?;
                        self.log(
                            "warn",
                            "trakt",
                            &format!("{}; the change was dropped", explain(&error)),
                            Some(media_id),
                        )?;
                    } else {
                        let mut item = item.clone();
                        item["attempts"] = json!(attempts);
                        if self.get(OUTBOX, id)?.is_some() {
                            self.put(OUTBOX, id, &item)?;
                        }
                        self.log("warn", "trakt", &explain(&error), Some(media_id))?;
                        held.push(media_id.to_owned());
                    }
                }
                Err(error) => {
                    self.log("warn", "trakt", &explain(&error), None)?;
                    break;
                }
            }
        }
        Ok(self.list(OUTBOX)?.len())
    }
    pub(super) async fn sync_trakt(&self) -> Result<Value, String> {
        if self.prefs()?["traktConnected"] != true {
            return Err("Connect Trakt in Settings first".into());
        }
        Ok(json!({ "outbox": self.flush_trakt().await? }))
    }

    async fn trakt_watched(&self, kind: &str) -> Result<Vec<Value>, String> {
        let mut result = Vec::new();
        let mut previous = Value::Null;
        for page in 1..=MAX_PAGES {
            let page = page.to_string();
            let mut query = vec![("page", page.as_str()), ("limit", PAGE_LIMIT)];
            if kind == "shows" {
                // Episode progress and specials are left out unless asked for.
                query.extend([("extended", "progress"), ("specials", "true")]);
            }
            let items = self
                .trakt_call(Method::GET, &format!("sync/watched/{kind}"), &query, None)
                .await
                .map_err(|error| explain(&error))?;
            let list = items.as_array().ok_or("Trakt returned invalid history")?;
            // Trakt may shrink pages, so only an empty page marks the end.
            if list.is_empty() || items == previous {
                break;
            }
            result.extend(list.iter().cloned());
            previous = items;
        }
        Ok(result)
    }
    pub(super) async fn import_trakt(&self) -> Result<Value, String> {
        let movies = self.trakt_watched("movies").await?;
        let shows = self.trakt_watched("shows").await?;
        let counts = self.merge_trakt(&movies, &shows)?;
        self.log("info", "trakt", "Imported watched history from Trakt", None)?;
        Ok(counts)
    }
    /// Only fills gaps: anything already watched here keeps its own date.
    fn merge_trakt(&self, movies: &[Value], shows: &[Value]) -> Result<Value, String> {
        let (mut added_movies, mut added_shows, mut added_episodes, mut skipped) = (0, 0, 0, 0);
        for (kind, item) in movies
            .iter()
            .map(|item| ("movie", item))
            .chain(shows.iter().map(|item| ("series", item)))
        {
            let title = &item[if kind == "movie" { "movie" } else { "show" }];
            let id = strv(&title["ids"], "imdb");
            if !is_imdb(id) || strv(title, "title").is_empty() {
                skipped += 1;
                continue;
            }
            let mut state = self
                .get("watch-state", id)?
                .unwrap_or_else(|| json!({"mediaId":id,"episodes":[]}));
            if kind == "movie" {
                if state["movieWatchedAt"].as_i64().is_some() {
                    continue;
                }
                state["movieWatchedAt"] = json!(millis(&item["last_watched_at"]));
                added_movies += 1;
            } else {
                let known = watched_episodes(&state)
                    .into_iter()
                    .map(|(season, episode, _)| (season, episode))
                    .collect::<std::collections::HashSet<_>>();
                let mut episodes = state["episodes"].as_array().cloned().unwrap_or_default();
                let before = episodes.len();
                for season in item["seasons"].as_array().into_iter().flatten() {
                    let Some(number) = season["number"].as_i64().filter(|n| *n >= 0) else {
                        continue;
                    };
                    for episode in season["episodes"].as_array().into_iter().flatten() {
                        let Some(e) = episode["number"]
                            .as_i64()
                            .filter(|n| (1..=10_000).contains(n))
                        else {
                            continue;
                        };
                        if episode["plays"].as_u64() != Some(0) && !known.contains(&(number, e)) {
                            episodes.push(json!({"season":number,"episode":e,"watchedAt":millis(&episode["last_watched_at"])}));
                        }
                    }
                }
                if episodes.len() == before {
                    continue;
                }
                added_shows += 1;
                added_episodes += episodes.len() - before;
                episodes.sort_by_key(|item| (item["season"].as_i64(), item["episode"].as_i64()));
                state["episodes"] = json!(episodes);
            }
            state["updatedAt"] = json!(now());
            // Backups require title metadata for every watched title.
            if self.get("media", id)?.is_none() {
                self.put("media", id, &title_media(id, kind, title))?;
            }
            self.put("watch-state", id, &state)?;
        }
        Ok(
            json!({"movies":added_movies,"shows":added_shows,"episodes":added_episodes,"skipped":skipped}),
        )
    }
}

/// Retries changes left over from the last session.
pub(super) fn start(runtime: &Runtime) {
    let prefs = runtime.prefs().unwrap_or_default();
    if prefs["traktConnected"] == true
        && prefs["traktSync"] != false
        && runtime.list(OUTBOX).is_ok_and(|items| !items.is_empty())
    {
        runtime.spawn_trakt_flush();
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::moviebox::tests::test_runtime;
    use axum::{
        extract::State,
        http::{HeaderMap, StatusCode, Uri},
        Json, Router,
    };
    use std::path::Path;

    pub(in crate::moviebox) type Seen = Arc<Mutex<Vec<(String, Value, String)>>>;
    type Replies = Arc<Mutex<Vec<(&'static str, u16, Value)>>>;

    /// Answers each path with its queued replies in order and records every request.
    pub(in crate::moviebox) async fn trakt(
        replies: Vec<(&'static str, u16, Value)>,
    ) -> (Runtime, Seen, tokio::task::JoinHandle<()>) {
        async fn answer(
            State((seen, replies)): State<(Seen, Replies)>,
            uri: Uri,
            headers: HeaderMap,
            body: String,
        ) -> (StatusCode, Json<Value>) {
            let bearer = headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            if uri.path().starts_with("/oauth/") {
                assert!(bearer.is_empty());
            } else {
                assert_eq!(headers["trakt-api-version"], "2");
                assert_eq!(headers["trakt-api-key"], "client-id");
                assert_eq!(headers["content-type"], "application/json");
            }
            seen.lock().unwrap().push((
                uri.to_string(),
                serde_json::from_str(&body).unwrap_or(Value::Null),
                bearer,
            ));
            let mut replies = replies.lock().unwrap();
            let index = replies
                .iter()
                .position(|(path, _, _)| *path == uri.path())
                .unwrap_or_else(|| panic!("unexpected request to {}", uri.path()));
            let (_, status, value) = replies.remove(index);
            (StatusCode::from_u16(status).unwrap(), Json(value))
        }
        let seen = Seen::default();
        let app = Router::new()
            .fallback(answer)
            .with_state((seen.clone(), Arc::new(Mutex::new(replies))));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut runtime = test_runtime(Path::new(":memory:"));
        runtime.provider_url = Some(root);
        (runtime, seen, server)
    }
    pub(in crate::moviebox) async fn sign_in(runtime: &Runtime) {
        *runtime.trakt.credential.lock().await = Some(Credential {
            client_id: "client-id".into(),
            client_secret: String::new(),
            access_token: "access-1".into(),
            refresh_token: "refresh-1".into(),
            expires_at: now() + 3_600_000,
        });
        runtime.trakt_account(true, Some("viewer")).unwrap();
    }
    fn mark(runtime: &Runtime, input: Value) {
        let before = runtime
            .get("watch-state", strv(&input, "mediaId"))
            .unwrap()
            .unwrap_or(Value::Null);
        let after = runtime.set_watched(&input).unwrap();
        runtime.queue_trakt(&before, &after).unwrap();
    }
    fn failure(status: Option<u16>, terminal: bool) -> RequestError {
        RequestError {
            message: String::new(),
            retry_at: 0,
            terminal,
            status,
        }
    }

    #[test]
    fn payloads_add_and_remove_movies_and_episodes() {
        let at = 1_409_562_611_000;
        assert_eq!(
            movie_payload(&json!({"imdb":"tt1375666"}), Some(at)),
            json!({"movies":[{"ids":{"imdb":"tt1375666"},"watched_at":"2014-09-01T09:10:11.000Z"}]})
        );
        assert_eq!(
            movie_payload(&json!({"tmdb":27205}), None),
            json!({"movies":[{"ids":{"tmdb":27205}}]})
        );
        let episodes = [(1, 1, at), (2, 3, at), (1, 2, at)];
        let ids = json!({"imdb":"tt0903747"});
        assert_eq!(
            episodes_payload(&ids, &episodes, false),
            json!({"shows":[{"ids":ids,"seasons":[
                {"number":1,"episodes":[
                    {"number":1,"watched_at":"2014-09-01T09:10:11.000Z"},
                    {"number":2,"watched_at":"2014-09-01T09:10:11.000Z"}]},
                {"number":2,"episodes":[{"number":3,"watched_at":"2014-09-01T09:10:11.000Z"}]}]}]})
        );
        assert_eq!(
            episodes_payload(&ids, &episodes, true),
            json!({"shows":[{"ids":ids,"seasons":[
                {"number":1,"episodes":[{"number":1},{"number":2}]},
                {"number":2,"episodes":[{"number":3}]}]}]})
        );
    }
    #[test]
    fn identifiers_prefer_imdb_then_tmdb_and_skip_unknown_titles() {
        assert_eq!(
            trakt_ids("tt0903747", None),
            Some(json!({"imdb":"tt0903747"}))
        );
        assert_eq!(
            trakt_ids("tmdb:series:1396", None),
            Some(json!({"tmdb":1396}))
        );
        assert_eq!(
            trakt_ids("addon:42", Some(&json!({"tmdbId":42}))),
            Some(json!({"tmdb":42}))
        );
        assert_eq!(trakt_ids("ttabc", None), None);
        assert_eq!(trakt_ids("addon:42", Some(&json!({}))), None);
    }
    #[test]
    fn device_poll_statuses_map_to_documented_states() {
        for (status, state) in [
            (400, "pending"),
            (404, "error"),
            (409, "error"),
            (410, "expired"),
            (418, "denied"),
            (429, "slow_down"),
            (403, "error"),
        ] {
            assert_eq!(poll_state(&failure(Some(status), status != 429)).0, state);
        }
        assert_eq!(poll_state(&failure(Some(503), false)).0, "pending");
        assert_eq!(poll_state(&failure(None, false)).0, "pending");
    }
    #[test]
    fn only_real_changes_are_queued_and_the_switch_is_respected() {
        let runtime = test_runtime(Path::new(":memory:"));
        let movie = json!({"mediaId":"tt1375666","watched":true});
        mark(&runtime, movie.clone());
        assert!(runtime.list(OUTBOX).unwrap().is_empty());
        runtime.trakt_account(true, Some("viewer")).unwrap();
        // Already watched: another add would create a second play on Trakt.
        mark(&runtime, movie);
        assert!(runtime.list(OUTBOX).unwrap().is_empty());
        mark(
            &runtime,
            json!({"mediaId":"tt0903747","season":1,"episodes":[1],"watched":true}),
        );
        mark(
            &runtime,
            json!({"mediaId":"tt0903747","season":1,"episodes":[1,2],"watched":true}),
        );
        mark(
            &runtime,
            json!({"mediaId":"tt0903747","season":1,"episodes":[1],"watched":false}),
        );
        mark(&runtime, json!({"mediaId":"addon:42","watched":true}));
        let queued = runtime.list(OUTBOX).unwrap();
        assert_eq!(queued.len(), 3);
        let episode =
            |i: usize| queued[i]["body"]["shows"][0]["seasons"][0]["episodes"][0]["number"].clone();
        assert_eq!(
            (episode(0), episode(1), episode(2)),
            (json!(1), json!(2), json!(1))
        );
        assert_eq!(queued[2]["remove"], true);
        let mut prefs = runtime.prefs().unwrap();
        prefs["traktSync"] = json!(false);
        runtime.put("settings", "preferences", &prefs).unwrap();
        mark(&runtime, json!({"mediaId":"tt0111161","watched":true}));
        assert_eq!(runtime.list(OUTBOX).unwrap().len(), 3);
    }
    #[tokio::test]
    async fn refused_changes_count_attempts_keep_order_and_are_dropped_at_the_cap() {
        let done = json!({"added":{"movies":1,"episodes":0},"not_found":{"movies":[]}});
        let (runtime, seen, server) = trakt(vec![
            ("/sync/history", 422, Value::Null),
            ("/sync/history", 200, done),
            ("/sync/history", 422, Value::Null),
            ("/sync/history/remove", 200, json!({})),
        ])
        .await;
        sign_in(&runtime).await;
        mark(&runtime, json!({"mediaId":"tt0000001","watched":true}));
        mark(&runtime, json!({"mediaId":"tt0000001","watched":false}));
        mark(&runtime, json!({"mediaId":"tt0000002","watched":true}));
        // The refused title waits with its later removal; the other title still goes out.
        assert_eq!(runtime.flush_trakt().await.unwrap(), 2);
        let mut first = runtime.list(OUTBOX).unwrap()[0].clone();
        assert_eq!(first["attempts"], 1);
        assert_eq!(seen.lock().unwrap().len(), 2);
        first["attempts"] = json!(MAX_ATTEMPTS - 1);
        runtime.put(OUTBOX, strv(&first, "id"), &first).unwrap();
        assert_eq!(runtime.flush_trakt().await.unwrap(), 0);
        assert_eq!(seen.lock().unwrap()[3].0, "/sync/history/remove");
        server.abort();
    }
    #[tokio::test]
    async fn an_outage_keeps_every_change_without_using_attempts() {
        let (runtime, seen, server) = trakt(vec![("/sync/history", 503, Value::Null)]).await;
        sign_in(&runtime).await;
        mark(&runtime, json!({"mediaId":"tt0000001","watched":true}));
        mark(&runtime, json!({"mediaId":"tt0000002","watched":true}));
        assert_eq!(runtime.flush_trakt().await.unwrap(), 2);
        assert_eq!(seen.lock().unwrap().len(), 1);
        assert!(runtime
            .list(OUTBOX)
            .unwrap()
            .iter()
            .all(|item| item["attempts"] == 0));
        server.abort();
    }
    #[test]
    fn the_outbox_is_bounded_and_drops_the_oldest() {
        let runtime = test_runtime(Path::new(":memory:"));
        runtime.trakt_account(true, Some("viewer")).unwrap();
        for index in 0..OUTBOX_LIMIT {
            let id = format!("old-{index}");
            runtime
                .put(OUTBOX, &id, &json!({"id":id,"mediaId":id}))
                .unwrap();
        }
        mark(&runtime, json!({"mediaId":"tt0000001","watched":true}));
        let waiting = runtime.list(OUTBOX).unwrap();
        assert_eq!(waiting.len(), OUTBOX_LIMIT);
        assert_eq!(waiting[0]["id"], "old-1");
        assert_eq!(waiting[OUTBOX_LIMIT - 1]["mediaId"], "tt0000001");
    }
    #[tokio::test]
    async fn device_sign_in_connects_and_an_expired_token_is_rotated_once() {
        let tokens = |n: u32| json!({"access_token":format!("access-{n}"),"refresh_token":format!("refresh-{n}"),"expires_in":604800});
        let (runtime, seen, server) = trakt(vec![
            (
                "/oauth/device/code",
                200,
                json!({"device_code":"device-secret","user_code":"5055CC52","verification_url":"https://auth.trakt.tv/activate","expires_in":600,"interval":5}),
            ),
            ("/oauth/device/token", 400, Value::Null),
            ("/oauth/device/token", 200, tokens(1)),
            ("/users/settings", 401, Value::Null),
            ("/oauth/token", 200, tokens(2)),
            ("/users/settings", 200, json!({"user":{"username":"viewer"}})),
        ])
        .await;
        let started = runtime
            .start_trakt_device("client-id", "client-secret")
            .await
            .unwrap();
        assert_eq!(
            started,
            json!({"userCode":"5055CC52","verificationUrl":"https://auth.trakt.tv/activate","expiresIn":600,"interval":5})
        );
        assert_eq!(
            runtime.poll_trakt_device().await.unwrap()["state"],
            "pending"
        );
        assert_eq!(
            runtime.poll_trakt_device().await.unwrap(),
            json!({"state":"connected"})
        );
        let status = runtime.trakt_status().await.unwrap();
        assert_eq!(status["connected"], true);
        assert_eq!(status["user"], "viewer");
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen[1].1["code"], "device-secret");
            assert_eq!(seen[4].1["refresh_token"], "refresh-1");
            assert_eq!(seen[4].1["redirect_uri"], REDIRECT_URI);
            assert_eq!(seen[5].2, "Bearer access-2");
        }
        let stored = format!(
            "{}{status}{:?}",
            runtime.prefs().unwrap(),
            runtime.logs(None).unwrap()
        );
        for secret in ["access-", "refresh-", "client-secret", "device-secret"] {
            assert!(!stored.contains(secret));
        }
        assert_eq!(runtime.poll_trakt_device().await.unwrap()["state"], "error");
        server.abort();
    }
    #[tokio::test]
    async fn a_rejected_refresh_signs_out_but_keeps_waiting_changes() {
        let (runtime, _, server) = trakt(vec![
            ("/sync/history", 401, Value::Null),
            ("/oauth/token", 400, json!({"error":"invalid_grant"})),
        ])
        .await;
        sign_in(&runtime).await;
        mark(&runtime, json!({"mediaId":"tt0000001","watched":true}));
        assert_eq!(runtime.flush_trakt().await.unwrap(), 1);
        assert_eq!(runtime.list(OUTBOX).unwrap()[0]["attempts"], 0);
        let status = runtime.trakt_status().await.unwrap();
        assert_eq!(status["connected"], false);
        assert_eq!(status["savedApp"], true);
        assert!(runtime.sync_trakt().await.is_err());
        server.abort();
    }
    #[tokio::test]
    async fn disconnect_forgets_the_account_even_when_revoking_fails() {
        let (runtime, seen, server) = trakt(vec![("/oauth/revoke", 500, Value::Null)]).await;
        sign_in(&runtime).await;
        mark(&runtime, json!({"mediaId":"tt0000001","watched":true}));
        runtime.disconnect_trakt().await.unwrap();
        assert_eq!(seen.lock().unwrap()[0].1["token"], "access-1");
        assert_eq!(
            runtime.trakt_status().await.unwrap(),
            json!({"connected":false,"user":"","builtIn":built_in().is_some(),"savedApp":false,"outbox":0})
        );
        server.abort();
    }
    #[tokio::test]
    async fn import_pages_through_history_and_never_changes_local_dates() {
        let movie = |id: &str| json!({"plays":1,"last_watched_at":"2014-09-01T09:10:11.000Z","movie":{"title":"Film","year":2010,"ids":{"imdb":id,"tmdb":27205}}});
        let (runtime, seen, server) = trakt(vec![
            (
                "/sync/watched/movies",
                200,
                json!([movie("tt0000001"), movie("tt0000002")]),
            ),
            (
                "/sync/watched/movies",
                200,
                json!([{"plays":1,"movie":{"title":"No id","ids":{"trakt":9}}}]),
            ),
            ("/sync/watched/movies", 200, json!([])),
            (
                "/sync/watched/shows",
                200,
                json!([{"show":{"title":"Show","year":2008,"ids":{"imdb":"tt0903747"}},"seasons":[{"number":1,"episodes":[
                    {"number":1,"plays":1,"last_watched_at":"2014-09-01T09:10:11.000Z"},
                    {"number":2,"plays":2,"last_watched_at":"2014-09-01T09:10:11.000Z"}]}]}]),
            ),
            ("/sync/watched/shows", 200, json!([])),
        ])
        .await;
        sign_in(&runtime).await;
        let local = json!({"mediaId":"tt0000001","movieWatchedAt":5,"episodes":[],"updatedAt":5});
        runtime.put("watch-state", "tt0000001", &local).unwrap();
        runtime
            .put(
                "media",
                "tt0000001",
                &json!({"id":"tt0000001","title":"Film","kind":"movie"}),
            )
            .unwrap();
        runtime
            .put("watch-state", "tt0903747", &json!({"mediaId":"tt0903747","episodes":[{"season":1,"episode":1,"watchedAt":7}],"updatedAt":7}))
            .unwrap();
        assert_eq!(
            runtime.import_trakt().await.unwrap(),
            json!({"movies":1,"shows":1,"episodes":1,"skipped":1})
        );
        assert_eq!(
            runtime.get("watch-state", "tt0000001").unwrap().unwrap(),
            local
        );
        assert!(runtime.is_watched("tt0000002", None, None).unwrap());
        let show = runtime.get("watch-state", "tt0903747").unwrap().unwrap();
        assert_eq!(show["episodes"][0]["watchedAt"], 7);
        assert_eq!(show["episodes"][1]["watchedAt"], 1_409_562_611_000_i64);
        assert!(runtime.list(OUTBOX).unwrap().is_empty());
        assert_eq!(
            seen.lock().unwrap()[3].0,
            "/sync/watched/shows?page=1&limit=250&extended=progress&specials=true"
        );
        // Imported titles must survive a backup, which rejects progress without metadata.
        let folder = tempfile::tempdir().unwrap();
        let backup = folder.path().join("history.movibox-backup");
        runtime.export_backup(&backup).unwrap();
        assert_eq!(runtime.preview_backup(&backup).unwrap()["watchStates"], 3);
        server.abort();
    }
}
