//! The OpenSubtitles account: where its secrets live, how its session is renewed, and the state
//! Settings may show. The API key, the session token and the password exist only in the system
//! credential store; documents hold what happened to the account, never a secret.
use super::{api_base, auth_entry, API};
use crate::moviebox::{
    now,
    requests::{Lane, RequestError},
    strv, Runtime,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// OpenSubtitles refuses requests whose User-Agent does not name the app and its version.
const USER_AGENT: &str = concat!("MoviBox v", env!("CARGO_PKG_VERSION"));
const ACCOUNT: (&str, &str) = ("subtitle-account", "opensubtitles");
const QUOTA: (&str, &str) = ("subtitle-quota", "opensubtitles");
const UNREADABLE: &str =
    "MoviBox could not read the saved OpenSubtitles sign-in. Connect it again in Settings.";

// No `Debug`: this must never reach a log line or an error message.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Credential {
    key: String,
    base: String,
    token: String,
    expires_at: i64,
    username: String,
    password: String,
}

/// What one OpenSubtitles request may send.
pub(super) struct Access {
    key: String,
    pub base: String,
    token: Option<String>,
}

impl Access {
    pub(super) fn sign(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        let request = request
            .header("Api-Key", &self.key)
            .header("User-Agent", USER_AGENT);
        match &self.token {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    }
}

/// When a session token says it stops working, in milliseconds.
fn token_expiry(token: &str) -> Option<i64> {
    let payload = token.split('.').nth(1)?;
    let (mut bytes, mut buffer, mut bits) = (Vec::new(), 0u32, 0u32);
    for c in payload.bytes() {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => return None,
        };
        buffer = buffer << 6 | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    serde_json::from_slice::<Value>(&bytes).ok()?["exp"]
        .as_i64()?
        .checked_mul(1000)
}

fn refusal(error: &RequestError, signing_in: bool) -> String {
    match error.status {
        Some(401) if signing_in => "OpenSubtitles did not accept this username and password.",
        Some(401 | 403) => "OpenSubtitles did not accept this API key.",
        Some(429) => "OpenSubtitles is limiting requests. Wait a minute and try again.",
        _ => return error.message.clone(),
    }
    .into()
}

impl Runtime {
    fn subtitle_credential(&self) -> Result<Option<Credential>, String> {
        // Tests keep the sign-in in memory and never touch the developer's credential store.
        #[cfg(test)]
        if std::env::var_os("MOVIBOX_LIVE_ACCEPTANCE").is_none() {
            let saved = self.subtitles.credential.lock().map_err(|_| UNREADABLE)?;
            return Ok(saved
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok()));
        }
        let entry = auth_entry()?;
        let raw = match entry.get_secret() {
            Ok(raw) => raw,
            Err(keyring::Error::NoEntry) => return Ok(None),
            Err(_) => return Err(UNREADABLE.into()),
        };
        if let Ok(saved) = serde_json::from_slice(&raw) {
            return Ok(Some(saved));
        }
        // A sign-in saved by an earlier version is a password string, which Windows keeps as UTF-16.
        Ok(entry
            .get_password()
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok()))
    }

    fn save_subtitle_credential(&self, saved: &Credential) -> Result<(), String> {
        const FAILED: &str = "Could not save the OpenSubtitles sign-in in the system keychain";
        let raw = serde_json::to_vec(saved).map_err(|_| FAILED)?;
        #[cfg(test)]
        if std::env::var_os("MOVIBOX_LIVE_ACCEPTANCE").is_none() {
            *self.subtitles.credential.lock().map_err(|_| FAILED)? =
                Some(String::from_utf8(raw).map_err(|_| FAILED)?);
            return Ok(());
        }
        // Bytes, not a password string: Windows stores strings as UTF-16, halving its 2,560-byte limit.
        auth_entry()?.set_secret(&raw).map_err(|_| FAILED.into())
    }

    fn forget_subtitle_credential(&self) -> Result<(), String> {
        #[cfg(test)]
        if std::env::var_os("MOVIBOX_LIVE_ACCEPTANCE").is_none() {
            *self.subtitles.credential.lock().map_err(|_| UNREADABLE)? = None;
            return Ok(());
        }
        match auth_entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Could not remove the OpenSubtitles sign-in".into()),
        }
    }

    /// Credentials only ever go to the two hosts OpenSubtitles documents.
    fn subtitle_api(&self, host: &str) -> Result<String, String> {
        #[cfg(test)]
        if let Some(api) = self.subtitles.api.lock().ok().and_then(|api| api.clone()) {
            return Ok(api);
        }
        let host = host.trim_end_matches('/').trim_end_matches("/api/v1");
        if host.is_empty() {
            return Ok(API.into());
        }
        api_base(host)
    }

    fn note_account(&self, change: impl FnOnce(&mut Value)) -> Result<(), String> {
        let mut account = self.get(ACCOUNT.0, ACCOUNT.1)?.unwrap_or_else(|| json!({}));
        change(&mut account);
        self.put(ACCOUNT.0, ACCOUNT.1, &account)
    }

    async fn subtitle_login(
        &self,
        key: &str,
        username: &str,
        password: &str,
    ) -> Result<(String, String, i64), RequestError> {
        let api = self
            .subtitle_api("")
            .map_err(|message| RequestError::terminal(&message))?;
        let response = self
            .subtitles
            .requests
            .json(
                self.client
                    .post(format!("{api}/login"))
                    .header("Api-Key", key)
                    .header("User-Agent", USER_AGENT)
                    .json(&json!({"username":username,"password":password})),
                Lane::Provider,
                0,
            )
            .await?;
        let token = strv(&response, "token");
        if token.is_empty() {
            return Err(RequestError {
                message: "OpenSubtitles did not open a session".into(),
                terminal: true,
                retry_at: 0,
                status: Some(401),
            });
        }
        let base = self
            .subtitle_api(strv(&response, "base_url"))
            .map_err(|message| RequestError::terminal(&message))?;
        // The service does not state how long a session lasts; its token does.
        let expires = token_expiry(token)
            .filter(|at| *at > now())
            .unwrap_or(now() + 23 * 3_600_000);
        Ok((token.into(), base, expires))
    }

    /// What to send OpenSubtitles right now, renewing the session when it has run out or, with
    /// `rejected`, when the service just refused its token. `Ok(None)`: no account is connected.
    /// `Err`: one is, but its saved sign-in cannot be read.
    ///
    /// A session that cannot be renewed falls back to the API key alone, which the service still
    /// answers within a small daily allowance, so one bad password does not stop every search.
    pub(super) async fn subtitle_access(
        &self,
        rejected: Option<&Access>,
    ) -> Result<Option<Access>, String> {
        if self.prefs()?["subtitlesAccount"]["connected"] != true {
            return Ok(None);
        }
        let saved = self.subtitle_credential()?.ok_or(UNREADABLE)?;
        if saved.key.is_empty() {
            return Err(UNREADABLE.into());
        }
        let rejected = rejected.and_then(|access| access.token.as_deref());
        let usable = |saved: &Credential| {
            !saved.token.is_empty()
                && saved.expires_at > now() + 60_000
                && rejected != Some(saved.token.as_str())
        };
        let with_session = |saved: Credential| -> Result<Option<Access>, String> {
            Ok(Some(Access {
                base: self.subtitle_api(&saved.base)?,
                key: saved.key,
                token: Some(saved.token),
            }))
        };
        let key_only = |key: String| -> Result<Option<Access>, String> {
            Ok(Some(Access {
                base: self.subtitle_api("")?,
                key,
                token: None,
            }))
        };
        if usable(&saved) {
            return with_session(saved);
        }
        let account = self.get(ACCOUNT.0, ACCOUNT.1)?.unwrap_or_default();
        if saved.password.is_empty()
            || strv(&account, "problem") == "wrong_password"
            || account["loginRetryAt"].as_i64().unwrap_or(0) > now()
        {
            return key_only(saved.key);
        }
        // One renewal at a time: OpenSubtitles allows very few sign-ins a minute.
        let _renewing = self.subtitles.login.lock().await;
        let mut saved = self.subtitle_credential()?.ok_or(UNREADABLE)?;
        if usable(&saved) {
            return with_session(saved);
        }
        match self
            .subtitle_login(&saved.key, &saved.username, &saved.password)
            .await
        {
            Ok((token, base, expires)) => {
                saved.token = token;
                saved.base = base;
                saved.expires_at = expires;
                self.save_subtitle_credential(&saved)?;
                self.note_account(|account| {
                    account["problem"] = Value::Null;
                    account["loginRetryAt"] = Value::Null;
                })?;
                with_session(saved)
            }
            Err(error) => {
                self.note_account(|account| {
                    if error.status == Some(401) {
                        // Asking again with a refused password only gets the account locked.
                        account["problem"] = json!("wrong_password");
                    } else {
                        account["loginRetryAt"] = json!(error.retry_at.max(now() + 300_000));
                    }
                })?;
                key_only(saved.key)
            }
        }
    }

    /// One OpenSubtitles call. A refused session is renewed once and the call repeated.
    pub(super) async fn opensubtitles(
        &self,
        access: Access,
        ttl: i64,
        build: impl Fn(&Access) -> reqwest::RequestBuilder,
    ) -> Result<Value, RequestError> {
        let requests = &self.subtitles.requests;
        let mut result = requests
            .json(access.sign(build(&access)), Lane::Provider, ttl)
            .await;
        if access.token.is_some() && result.as_ref().is_err_and(|e| e.status == Some(401)) {
            if let Ok(Some(renewed)) = self.subtitle_access(Some(&access)).await {
                result = requests
                    .json(renewed.sign(build(&renewed)), Lane::Provider, ttl)
                    .await;
            }
        }
        let refused = result
            .as_ref()
            .is_err_and(|e| matches!(e.status, Some(401 | 403)));
        let _ = self.note_account(|account| {
            if refused {
                account["problem"] = json!("refused");
            } else if result.is_ok() && account["problem"] == "refused" {
                account["problem"] = Value::Null;
            }
        });
        result
    }

    /// When OpenSubtitles downloads are allowed again, or 0 when they are allowed now.
    pub(super) fn subtitle_limit_until(&self) -> i64 {
        self.get(QUOTA.0, QUOTA.1)
            .ok()
            .flatten()
            .and_then(|quota| quota["until"].as_i64())
            .filter(|until| *until > now())
            .unwrap_or(0)
    }

    /// Remembers what a download says about the daily allowance.
    pub(super) fn note_subtitle_download(&self, response: &Value) {
        let reset = chrono::DateTime::parse_from_rfc3339(strv(response, "reset_time_utc"))
            .ok()
            .map(|at| at.timestamp_millis())
            .filter(|at| *at > now());
        let remaining = response["remaining"].as_i64();
        let _ = self.note_account(|account| {
            account["remaining"] = json!(remaining);
            account["resetAt"] = json!(reset);
            account["checkedAt"] = json!(now());
        });
        if remaining.is_some_and(|left| left <= 0) {
            let until = reset.unwrap_or(now() + 6 * 3_600_000);
            let _ = self.put(QUOTA.0, QUOTA.1, &json!({ "until": until }));
        }
    }

    /// The service refused a download because the daily allowance is used up.
    pub(super) fn note_subtitle_limit(&self) -> i64 {
        let known = self
            .get(ACCOUNT.0, ACCOUNT.1)
            .ok()
            .flatten()
            .and_then(|account| account["resetAt"].as_i64())
            .filter(|at| *at > now());
        // Without a stated reset time, look again in a few hours instead of assuming a full day.
        let until = known.unwrap_or(now() + 6 * 3_600_000);
        let _ = self.put(QUOTA.0, QUOTA.1, &json!({ "until": until }));
        let _ = self.note_account(|account| account["remaining"] = json!(0));
        until
    }

    pub(in crate::moviebox) async fn connect_subtitles(
        &self,
        input: &Value,
    ) -> Result<Value, String> {
        let key = strv(input, "key").trim();
        if !(8..=512).contains(&key.len()) {
            return Err("Enter your OpenSubtitles API key".into());
        }
        let username = strv(input, "username").trim();
        let password = strv(input, "password");
        if username.is_empty() != password.is_empty() {
            return Err("Enter both username and password, or leave both blank".into());
        }
        if username.len() > 256 || password.len() > 256 {
            return Err("That username or password is too long".into());
        }
        let mut saved = Credential {
            key: key.into(),
            base: self.subtitle_api("")?,
            ..Credential::default()
        };
        if username.is_empty() {
            let api = self.subtitle_api("")?;
            self.subtitles
                .requests
                .json(
                    self.client
                        .get(format!("{api}/infos/languages"))
                        .header("Api-Key", key)
                        .header("User-Agent", USER_AGENT),
                    Lane::Provider,
                    0,
                )
                .await
                .map_err(|error| refusal(&error, false))?;
        } else {
            let (token, base, expires) = self
                .subtitle_login(key, username, password)
                .await
                .map_err(|error| refusal(&error, true))?;
            saved.token = token;
            saved.base = base;
            saved.expires_at = expires;
            saved.username = username.into();
            // Kept so the session can be renewed when it runs out, about once a day.
            saved.password = password.into();
        }
        self.save_subtitle_credential(&saved)?;
        let mut preferences = self.prefs()?;
        preferences["subtitlesAccount"] =
            json!({"connected":true,"signedIn":!saved.token.is_empty()});
        self.put("settings", "preferences", &preferences)?;
        self.remove(ACCOUNT.0, ACCOUNT.1)?;
        self.remove(QUOTA.0, QUOTA.1)?;
        self.revive_subtitle_tasks(&["authentication", "not_configured", "quota"])?;
        self.subtitle_status(false).await
    }

    pub(in crate::moviebox) fn disconnect_subtitles(&self) -> Result<(), String> {
        self.forget_subtitle_credential()?;
        let mut preferences = self.prefs()?;
        preferences["subtitlesAccount"] = json!({"connected":false});
        self.put("settings", "preferences", &preferences)?;
        self.remove(ACCOUNT.0, ACCOUNT.1)?;
        self.remove(QUOTA.0, QUOTA.1)
    }

    /// The account as it really is, for Settings. With `check`, asks the service; without it,
    /// reports what MoviBox last saw and what the saved session's own expiry says.
    pub(in crate::moviebox) async fn subtitle_status(&self, check: bool) -> Result<Value, String> {
        let probe = super::search::ffprobe().is_some();
        if self.prefs()?["subtitlesAccount"]["connected"] != true {
            return Ok(json!({"state":"disconnected","embeddedTracks":probe}));
        }
        if check {
            if let Ok(Some(access)) = self.subtitle_access(None).await {
                if access.token.is_some() {
                    let user = self
                        .opensubtitles(access, 0, |access| {
                            self.client.get(format!("{}/infos/user", access.base))
                        })
                        .await;
                    if let Ok(user) = user {
                        let _ = self.note_account(|account| {
                            account["remaining"] = user["data"]["remaining_downloads"].clone();
                            account["allowed"] = user["data"]["allowed_downloads"].clone();
                            account["checkedAt"] = json!(now());
                        });
                    }
                }
            }
        }
        let Some(saved) = self.subtitle_credential().ok().flatten() else {
            return Ok(json!({"state":"unreadable","embeddedTracks":probe}));
        };
        let account = self.get(ACCOUNT.0, ACCOUNT.1)?.unwrap_or_default();
        let limit = self.subtitle_limit_until();
        let session = !saved.token.is_empty() && saved.expires_at > now();
        let state = if strv(&account, "problem") == "wrong_password" {
            "wrong_password"
        } else if limit > 0 {
            "limit"
        } else if strv(&account, "problem") == "refused" {
            "refused"
        } else if saved.username.is_empty() && saved.token.is_empty() {
            "key_only"
        } else if !session && saved.password.is_empty() {
            "expired"
        } else {
            "connected"
        };
        Ok(json!({
            "state": state,
            "signedIn": !saved.username.is_empty() || !saved.token.is_empty(),
            "renews": !saved.password.is_empty(),
            "sessionUntil": session.then_some(saved.expires_at),
            "limitUntil": (limit > 0).then_some(limit),
            "remaining": account["remaining"],
            "allowed": account["allowed"],
            "checkedAt": account["checkedAt"],
            "embeddedTracks": probe,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_token_states_its_own_expiry() {
        // {"alg":"none"}.{"exp":1900000000,"iss":"fixture"}.
        let token = "eyJhbGciOiJub25lIn0.eyJleHAiOjE5MDAwMDAwMDAsImlzcyI6ImZpeHR1cmUifQ.";
        assert_eq!(token_expiry(token), Some(1_900_000_000_000));
        assert_eq!(token_expiry("not-a-token"), None);
        assert_eq!(token_expiry("a.!!.c"), None);
        assert_eq!(token_expiry("a.e30.c"), None);
    }

    #[test]
    fn refusals_say_what_was_refused_without_repeating_what_was_sent() {
        let error = |status| RequestError {
            message: "Service returned HTTP".into(),
            retry_at: 0,
            terminal: true,
            status: Some(status),
        };
        assert!(refusal(&error(401), true).contains("username and password"));
        assert!(refusal(&error(403), true).contains("API key"));
        assert!(refusal(&error(401), false).contains("API key"));
        assert!(refusal(&error(429), true).contains("Wait a minute"));
    }
}
