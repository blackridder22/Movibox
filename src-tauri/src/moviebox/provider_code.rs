//! Connect TorBox with a sign-in code: MoviBox shows a short code, the user approves it on the
//! TorBox website, and TorBox hands back the account's API key. The key and the code that
//! redeems it stay in this process's memory; errors are fixed sentences, never service text.
use super::{now, strv, Runtime};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    sync::{LazyLock, Mutex},
    time::Duration,
};

const BUSY: &str = "TorBox is receiving too many requests. Wait a minute and try again.";
const UNREACHABLE: &str = "Could not reach TorBox. Check your internet connection.";
const UNAVAILABLE: &str = "Sign-in codes are unavailable right now. Try again.";

struct Pending {
    device_code: String,
    expires_at: i64,
    /// A key TorBox already handed over that could not be saved yet; the next check retries the
    /// save, because the code that produced it cannot be redeemed twice.
    token: Option<String>,
}

static PENDING: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Mutex::default);
/// One check at a time, so two overlapping checks cannot both try to redeem the same code.
static CHECKING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);
/// Redirects are refused so the code that redeems the key is only ever sent to TorBox.
static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("MoviBox/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("HTTP client")
});

fn pending() -> Result<std::sync::MutexGuard<'static, HashMap<String, Pending>>, String> {
    let mut attempts = PENDING.lock().map_err(|_| UNAVAILABLE)?;
    let at = now();
    attempts.retain(|_, attempt| attempt.expires_at > at);
    Ok(attempts)
}

/// The status and JSON body of a reply. A body that is too large or not JSON reads as null.
async fn reply(request: reqwest::RequestBuilder) -> Result<(u16, Value), String> {
    let mut response = request.send().await.map_err(|_| UNREACHABLE)?;
    let status = response.status().as_u16();
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNREACHABLE)? {
        if body.len() + chunk.len() > 64 * 1024 {
            return Ok((status, Value::Null));
        }
        body.extend_from_slice(&chunk);
    }
    Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

fn https(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|url| url.scheme() == "https" && url.has_host())
}
/// The page that opens with the code already typed in, when TorBox offers one on the same site
/// as the page where the code is typed by hand.
fn prefilled<'a>(complete: &'a str, verification: &str) -> Option<&'a str> {
    let site = |url: &str| reqwest::Url::parse(url).ok().map(|url| url.origin());
    (https(complete) && site(complete) == site(verification)).then_some(complete)
}

/// Asks TorBox for a sign-in code. The half of the answer that redeems the key stays here.
pub(super) async fn start(runtime: &Runtime, provider: &str) -> Result<Value, String> {
    if provider != "torbox" {
        return Err("Sign-in codes are only available for TorBox.".into());
    }
    let url = format!(
        "{}/user/auth/device/start?app=MoviBox",
        runtime.torbox_base()
    );
    let (status, body) = reply(CLIENT.get(url)).await?;
    if status == 429 {
        return Err(BUSY.into());
    }
    if status != 200 || body["success"] != true {
        return Err("TorBox could not create a sign-in code. Try again in a moment.".into());
    }
    let data = &body["data"];
    let (device_code, code, verification) = (
        strv(data, "device_code"),
        strv(data, "code"),
        strv(data, "verification_url"),
    );
    if device_code.is_empty()
        || device_code.len() > 512
        || code.is_empty()
        || code.len() > 12
        || !code.chars().all(|c| c.is_ascii_alphanumeric())
        || !https(verification)
    {
        return Err("TorBox returned an incomplete sign-in code. Try again.".into());
    }
    let friendly = Some(strv(data, "friendly_verification_url"))
        .filter(|url| https(url))
        .unwrap_or(verification);
    let complete = prefilled(strv(data, "verification_url_complete"), verification);
    let at = now();
    // TorBox's own clock decides when the code dies; the countdown here only has to be close.
    let seconds = data["expires_in"]
        .as_i64()
        .filter(|seconds| *seconds > 0)
        .or_else(|| {
            chrono::DateTime::parse_from_rfc3339(strv(data, "expires_at"))
                .ok()
                .map(|expiry| (expiry.timestamp_millis() - at) / 1000)
                .filter(|seconds| *seconds > 0)
        })
        .unwrap_or(600)
        .min(3600);
    let expires_at = at + seconds * 1000;
    let attempt = uuid::Uuid::new_v4().to_string();
    pending()?.insert(
        attempt.clone(),
        Pending {
            device_code: device_code.into(),
            expires_at,
            token: None,
        },
    );
    Ok(json!({
        "attempt": attempt,
        "code": code,
        "verificationUrl": complete.unwrap_or(verification),
        "prefilled": complete.is_some(),
        "friendlyUrl": friendly,
        "expiresAt": expires_at,
        "interval": data["interval"].as_i64().unwrap_or(5).clamp(3, 60),
    }))
}

/// Checks once whether the code was approved. When it was, `connect` verifies and saves the key
/// exactly as a pasted key is, and its answer is returned as the account.
pub(super) async fn poll<F, Fut>(
    runtime: &Runtime,
    attempt: &str,
    connect: F,
) -> Result<Value, String>
where
    F: FnOnce(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let _checking = CHECKING.lock().await;
    let known = pending()?
        .get(attempt)
        .map(|found| (found.device_code.clone(), found.token.clone()));
    let Some((device_code, saved)) = known else {
        return Ok(json!({"state":"expired"}));
    };
    let token = match saved {
        Some(token) => token,
        None => {
            let url = format!("{}/user/auth/device/token", runtime.torbox_base());
            let (status, body) = reply(
                CLIENT
                    .post(url)
                    .json(&json!({ "device_code": device_code })),
            )
            .await?;
            let token = strv(&body["data"], "access_token");
            let state = match (status, strv(&body, "error")) {
                (200, _) if body["success"] == true && !token.is_empty() => "connected",
                (400, "DEVICE_CODE_NOT_USED") => return Ok(json!({"state":"waiting"})),
                (400, "DEVICE_CODE_USED") => "used",
                (404, "ITEM_NOT_FOUND") => "expired",
                (429, _) => return Err(BUSY.into()),
                _ => return Err("TorBox could not confirm the sign-in yet.".into()),
            };
            let mut attempts = pending()?;
            if state != "connected" {
                attempts.remove(attempt);
                return Ok(json!({ "state": state }));
            }
            // Closing the dialog forgets the attempt; a key that arrives after that is dropped.
            let Some(found) = attempts.get_mut(attempt) else {
                return Ok(json!({"state":"expired"}));
            };
            found.token = Some(token.into());
            token.into()
        }
    };
    let account = connect(token).await?;
    PENDING.lock().map_err(|_| UNAVAILABLE)?.remove(attempt);
    Ok(json!({"state":"connected","account":account}))
}

/// Forgets a sign-in the user walked away from, along with anything it was holding.
pub(super) fn cancel(attempt: &str) -> Result<Value, String> {
    pending()?.remove(attempt);
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::moviebox::tests::test_runtime;
    use axum::{
        extract::Query,
        http::{HeaderMap, StatusCode},
        routing::{get, post},
        Json,
    };
    use std::{
        path::Path,
        sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        },
    };

    const DEVICE: &str = "device-secret-0001";
    const TOKEN: &str = "token-secret-0001";

    async fn serve(app: axum::Router) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        (
            url,
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }),
        )
    }
    fn started() -> Value {
        json!({"success":true,"error":null,"detail":"Successfully created your device code authorization.","data":{
            "device_code":DEVICE,"code":"123456","interval":1,"expires_in":600,
            "expires_at":"2099-01-01T00:00:00Z",
            "verification_url":"https://torbox.app/oauth/device?app=MoviBox",
            "verification_url_complete":"https://torbox.app/oauth/device?app=MoviBox&code=123456",
            "friendly_verification_url":"https://tor.box/link"
        }})
    }
    fn failure(status: u16, error: &str) -> (StatusCode, Json<Value>) {
        // The detail quotes secrets on purpose: none of it may reach the interface or the log.
        (
            StatusCode::from_u16(status).unwrap(),
            Json(
                json!({"success":false,"error":error,"detail":format!("{DEVICE} {TOKEN}"),"data":null}),
            ),
        )
    }
    /// A TorBox stand-in whose token route answers with `answers[n]` on its nth call, then keeps
    /// repeating the last one. Returns the runtime, the number of token calls and the server.
    async fn torbox(
        answers: Vec<(u16, Value)>,
    ) -> (Runtime, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let (url, server) = serve(
            axum::Router::new()
                .route(
                    "/user/auth/device/start",
                    get(|Query(query): Query<HashMap<String, String>>, headers: HeaderMap| async move {
                        assert_eq!(query["app"], "MoviBox");
                        assert!(headers.get("authorization").is_none());
                        Json(started())
                    }),
                )
                .route(
                    "/user/auth/device/token",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let count = count.clone();
                        let answers = answers.clone();
                        async move {
                            assert_eq!(body, json!({ "device_code": DEVICE }));
                            assert!(headers.get("authorization").is_none());
                            let call = count.fetch_add(1, Ordering::SeqCst);
                            let (status, body) = answers[call.min(answers.len() - 1)].clone();
                            (StatusCode::from_u16(status).unwrap(), Json(body))
                        }
                    }),
                )
                .route(
                    "/user/me",
                    get(|headers: HeaderMap| async move {
                        assert_eq!(headers["authorization"], format!("Bearer {TOKEN}"));
                        Json(json!({"success":true,"data":{"id":7,"plan":2,"premium_expires_at":"2099-01-01T00:00:00Z"}}))
                    }),
                ),
        )
        .await;
        let mut runtime = test_runtime(Path::new(":memory:"));
        runtime.provider_url = Some(url);
        (runtime, calls, server)
    }
    fn waiting() -> (u16, Value) {
        let (status, Json(body)) = failure(400, "DEVICE_CODE_NOT_USED");
        (status.as_u16(), body)
    }
    fn redeemed() -> (u16, Value) {
        (
            200,
            json!({"success":true,"error":null,"detail":"Token has been successfully redeemed.","data":{"access_token":TOKEN,"token_type":"Bearer"}}),
        )
    }
    /// What `provider.connect` does with a key, minus the OS credential store.
    async fn verify(runtime: &Runtime, key: String) -> Result<Value, String> {
        let account = runtime.verify_account("torbox", &key).await?;
        Ok(json!({"connected":true,"plan":account["plan"],"expiresAt":account["expiresAt"]}))
    }
    fn assert_no_secrets(runtime: &Runtime, shown: &[&str]) {
        let kept = format!(
            "{}{:?}{}",
            runtime.prefs().unwrap(),
            runtime.logs(None).unwrap(),
            shown.join(" ")
        );
        for secret in [DEVICE, TOKEN] {
            assert!(!kept.contains(secret), "a secret left native memory");
        }
    }

    #[tokio::test]
    async fn a_code_waits_until_it_is_approved_and_then_connects() {
        let (runtime, calls, server) = torbox(vec![waiting(), redeemed()]).await;
        let code = start(&runtime, "torbox").await.unwrap();
        let attempt = strv(&code, "attempt").to_owned();
        assert_eq!(
            json!({
                "code": code["code"], "verificationUrl": code["verificationUrl"],
                "prefilled": code["prefilled"],
                "friendlyUrl": code["friendlyUrl"], "interval": code["interval"],
            }),
            json!({
                "code": "123456",
                "verificationUrl": "https://torbox.app/oauth/device?app=MoviBox&code=123456",
                "prefilled": true,
                "friendlyUrl": "https://tor.box/link", "interval": 3,
            })
        );
        let left = code["expiresAt"].as_i64().unwrap() - now();
        assert!((590_000..=600_000).contains(&left));
        assert_eq!(code.as_object().unwrap().len(), 7);

        let first = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(first, json!({"state":"waiting"}));
        let second = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(
            second,
            json!({"state":"connected","account":{"connected":true,"plan":2,"expiresAt":"2099-01-01T00:00:00Z"}})
        );
        // A connected attempt is forgotten: asking again never reaches TorBox.
        let third = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(third, json!({"state":"expired"}));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_no_secrets(
            &runtime,
            &[&code.to_string(), &first.to_string(), &second.to_string()],
        );
        server.abort();
    }

    #[test]
    fn the_prefilled_page_is_only_used_on_the_site_where_the_code_is_typed() {
        let typed = "https://torbox.app/oauth/device?app=MoviBox";
        assert_eq!(
            prefilled(
                "https://torbox.app/oauth/device?app=MoviBox&code=123456",
                typed
            ),
            Some("https://torbox.app/oauth/device?app=MoviBox&code=123456")
        );
        for other in [
            "",
            "http://torbox.app/oauth/device?code=123456",
            "https://torbox.app.example/oauth/device?code=123456",
            "https://example.org/?next=https://torbox.app",
        ] {
            assert_eq!(prefilled(other, typed), None, "{other}");
        }
    }

    #[tokio::test]
    async fn an_expired_code_says_so_and_is_forgotten() {
        let (status, Json(body)) = failure(404, "ITEM_NOT_FOUND");
        let (runtime, calls, server) = torbox(vec![(status.as_u16(), body)]).await;
        let attempt = strv(&start(&runtime, "torbox").await.unwrap(), "attempt").to_owned();
        for _ in 0..2 {
            let answer = poll(&runtime, &attempt, |key| verify(&runtime, key))
                .await
                .unwrap();
            assert_eq!(answer, json!({"state":"expired"}));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // A code that ran out of time here is dropped without asking TorBox about it.
        let late = strv(&start(&runtime, "torbox").await.unwrap(), "attempt").to_owned();
        PENDING.lock().unwrap().get_mut(&late).unwrap().expires_at = now() - 1;
        let answer = poll(&runtime, &late, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(answer, json!({"state":"expired"}));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(!PENDING.lock().unwrap().contains_key(&late));
        assert_no_secrets(&runtime, &[]);
        server.abort();
    }

    #[tokio::test]
    async fn a_code_that_was_already_used_asks_for_a_new_one() {
        let (status, Json(body)) = failure(400, "DEVICE_CODE_USED");
        let (runtime, _, server) = torbox(vec![(status.as_u16(), body)]).await;
        let attempt = strv(&start(&runtime, "torbox").await.unwrap(), "attempt").to_owned();
        let answer = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(answer, json!({"state":"used"}));
        assert!(!PENDING.lock().unwrap().contains_key(&attempt));
        assert_no_secrets(&runtime, &[&answer.to_string()]);
        server.abort();
    }

    #[tokio::test]
    async fn a_key_that_could_not_be_saved_is_retried_without_redeeming_twice() {
        let (status, Json(body)) = failure(500, "UNKNOWN_ERROR");
        let (runtime, calls, server) =
            torbox(vec![(status.as_u16(), body), waiting(), redeemed()]).await;
        let attempt = strv(&start(&runtime, "torbox").await.unwrap(), "attempt").to_owned();
        let unsure = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap_err();
        assert_eq!(unsure, "TorBox could not confirm the sign-in yet.");
        let still = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(still, json!({"state":"waiting"}));

        let refused = poll(&runtime, &attempt, |_| async {
            Err("Could not save provider token".to_string())
        })
        .await
        .unwrap_err();
        assert_eq!(refused, "Could not save provider token");
        let connected = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(connected["state"], "connected");
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        assert_no_secrets(&runtime, &[&unsure, &refused, &connected.to_string()]);
        server.abort();
    }

    #[tokio::test]
    async fn closing_the_dialog_forgets_the_attempt() {
        let (runtime, calls, server) = torbox(vec![redeemed()]).await;
        let attempt = strv(&start(&runtime, "torbox").await.unwrap(), "attempt").to_owned();
        assert_eq!(cancel(&attempt).unwrap(), Value::Null);
        assert_eq!(cancel("never-started").unwrap(), Value::Null);
        let answer = poll(&runtime, &attempt, |key| verify(&runtime, key))
            .await
            .unwrap();
        assert_eq!(answer, json!({"state":"expired"}));
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        server.abort();
    }

    #[tokio::test]
    async fn a_failing_start_gives_a_plain_error() {
        for (answer, expected) in [
            (
                failure(500, "UNKNOWN_ERROR"),
                "TorBox could not create a sign-in code. Try again in a moment.",
            ),
            (failure(429, "RATE_LIMIT_EXCEEDED"), BUSY),
            (
                (
                    StatusCode::OK,
                    Json(
                        json!({"success":true,"data":{"device_code":DEVICE,"code":"12 34","verification_url":"http://torbox.app"}}),
                    ),
                ),
                "TorBox returned an incomplete sign-in code. Try again.",
            ),
        ] {
            let (url, server) = serve(axum::Router::new().route(
                "/user/auth/device/start",
                get(move || {
                    let answer = answer.clone();
                    async move { answer }
                }),
            ))
            .await;
            let mut runtime = test_runtime(Path::new(":memory:"));
            runtime.provider_url = Some(url);
            let error = start(&runtime, "torbox").await.unwrap_err();
            assert_eq!(error, expected);
            assert_no_secrets(&runtime, &[&error]);
            server.abort();
        }
        let mut runtime = test_runtime(Path::new(":memory:"));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        runtime.provider_url = Some(format!("http://{}", listener.local_addr().unwrap()));
        drop(listener);
        assert_eq!(start(&runtime, "torbox").await.unwrap_err(), UNREACHABLE);
        assert_eq!(
            start(&runtime, "realdebrid").await.unwrap_err(),
            "Sign-in codes are only available for TorBox."
        );
    }
}
