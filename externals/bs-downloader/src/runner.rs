use crate::{
    auth::{AuthClient, AuthError, AuthTokens, GuardType},
    cm::{CmError, SteamConnection},
    content::{CdnAuthorization, ContentClient, ContentError, DepotDownload},
    protocol::{Command, Options, emit},
    secret::Secret,
    transfer::{CancelToken, DownloadPhase},
};
use futures_util::future::BoxFuture;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex as AsyncMutex, mpsc};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, &'static str>;

pub async fn run(
    mut options: Options,
    input: &mut mpsc::Receiver<Command>,
    cancel: &CancelToken,
    session: &PendingSession,
) -> Result<()> {
    let manifest = options.manifest_id()?;
    // Pinned or nothing: refuse an unpinned version before signing in, so it mints no Steam session.
    if !crate::content::is_pinned(options.depot, manifest) {
        return Err("UnpinnedManifest");
    }
    let http = crate::network::client().map_err(|_| "ConnectionError")?;
    let handling = token_handling(&options);
    emit("Diagnostic", "Authentication", "");
    let tokens = authenticate(&mut options, http.clone(), input).await?;
    if handling.hold {
        session.hold(AuthClient::new(http.clone()), &tokens);
    }
    options.password.clear();
    let content = ContentClient::new(http.clone());
    let mut last_error = "ConnectionError";
    let mut announced = false;
    let progress = Arc::new(Mutex::new(ProgressDisplay::default()));
    for round in 0..3 {
        if round > 0 {
            tokio::time::sleep(Duration::from_secs(1 << round)).await;
        }
        emit("Diagnostic", "SteamConnection", round + 1);
        let result = async {
            let mut cm = SteamConnection::connect(http.clone()).await.map_err(cm_error)?;
            cm.log_on(&tokens.account_name, tokens.steam_id, tokens.refresh_token.expose(), options.remember).await.map_err(cm_error)?;
            if !announced {
                if handling.announce {
                    emit("Session", "Authenticated", Authenticated { username: &tokens.account_name, refresh_token: tokens.refresh_token.expose() });
                    hand_over(session, !crate::protocol::output_lost());
                }
                emit("Info", "SteamID", tokens.steam_id.to_string());
                announced = true;
            }
            emit("Diagnostic", "DepotAuthorization", "");
            let key: [u8; 32] = cm.depot_key(options.depot, options.app).await.map_err(cm_error)?
                .try_into().map_err(|_| "NoValidKey")?;
            let servers: Vec<_> = cm.content_servers().await.map_err(cm_error)?
                .into_iter().filter(|server| server.allowed_app_ids.is_empty() || server.allowed_app_ids.contains(&options.app)).collect();
            if servers.is_empty() { return Err("NoServer"); }
            for (index, server) in servers.iter().enumerate() {
                emit("Diagnostic", "CDN", serde_json::json!({"host": server.vhost, "attempt": index + 1, "round": round + 1}));
            }
            let cached = content.cached_manifest(&options.directory, options.depot, manifest, &key).await.map_err(content_error)?;
            let code = if cached.is_some() { 0 } else {
                emit("Diagnostic", "ManifestAuthorization", "");
                cm.manifest_request_code(options.depot, options.app, manifest).await.map_err(cm_error)?
            };
            let authorization = DepotAuthorization {
                cm: AsyncMutex::new(cm), app_id: options.app, depot_id: options.depot,
                failure: AuthorizationFailure::default(),
            };
            let plan = DepotDownload { depot_id: options.depot, manifest_id: manifest, request_code: code,
                depot_key: key, servers, authorization: Some(&authorization),
                destination: options.directory.clone(), cached_manifest: cached };
            match download(&content, &plan, cancel, &progress).await {
                Ok(()) => Ok(()),
                Err(error) => {
                    let code = download_failure(error, authorization.failure.get());
                    if retryable(code) { emit("Diagnostic", "CDNRetry", code); }
                    Err(code)
                }
            }
        }.await;
        match result {
            Ok(()) => {
                emit("Info", "Progress", "100");
                emit("Info", "Finished", "");
                return Ok(());
            }
            Err(code) if retryable(code) => last_error = code,
            Err(code) => return Err(code),
        }
    }
    Err(last_error)
}

/// Borrows the token rather than copying it into a `serde_json::Value`, whose copy nothing wipes.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Authenticated<'a> {
    username: &'a str,
    refresh_token: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
struct TokenHandling {
    /// The token goes to the host, which happens only when the host asked to remember it.
    announce: bool,
    /// The run holds the token until the host has it, and revokes it if that never happens.
    /// A token the host supplied is the host's to keep, so it is never held or revoked here.
    hold: bool,
}

fn token_handling(options: &Options) -> TokenHandling {
    TokenHandling {
        announce: options.remember,
        hold: options.refresh_token.is_none(),
    }
}

/// The host holds the token only once the line carrying it was written. Otherwise it stays
/// held and is revoked, rather than left as a persistent session that nobody holds.
fn hand_over(session: &PendingSession, written: bool) {
    if written {
        session.release();
    }
}

struct HeldToken {
    client: AuthClient,
    refresh_token: Secret,
    access_token: Secret,
}

/// A Steam session this process signed in that nobody else holds yet. It lives outside `run`
/// so that main can revoke it on success, failure and cancellation alike: a session the user
/// did not ask to remember, or a remembered one that never reached the host, must not outlive
/// the process.
#[derive(Default)]
pub struct PendingSession(Mutex<Option<HeldToken>>);

pub enum Revocation {
    NotNeeded,
    Revoked,
    /// A non-secret code: the EResult number, or the mapped error code.
    Failed(String),
}

impl PendingSession {
    fn hold(&self, client: AuthClient, tokens: &AuthTokens) {
        *self.lock() = Some(HeldToken {
            client,
            refresh_token: tokens.refresh_token.clone(),
            access_token: tokens.access_token.clone(),
        });
    }

    /// Called once Session/Authenticated has handed the token to the host.
    fn release(&self) {
        self.lock().take();
    }

    /// Network only. It writes nothing, because writing to a host that has gone away ends the
    /// process; the caller reports the outcome once its other shutdown work is done.
    pub async fn revoke(&self) -> Revocation {
        let Some(held) = self.lock().take() else {
            return Revocation::NotNeeded;
        };
        match held
            .client
            .revoke(held.refresh_token.expose(), held.access_token.expose())
            .await
        {
            Ok(()) => Revocation::Revoked,
            Err(AuthError::Steam { result }) => Revocation::Failed(result.to_string()),
            Err(error) => Revocation::Failed(auth_error(error).to_owned()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<HeldToken>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl Revocation {
    /// Best effort: a failure becomes a warning and never changes the download's result.
    pub fn report(self) {
        match self {
            Self::NotNeeded => {}
            Self::Revoked => emit("Diagnostic", "SessionRevocation", ""),
            Self::Failed(code) => {
                emit("Diagnostic", "SessionRevocation", code);
                emit("Warning", "SessionNotRevoked", "");
            }
        }
    }
}

/// Serializes token requests over the download's CM while CDN requests run concurrently.
struct DepotAuthorization {
    cm: AsyncMutex<SteamConnection>,
    app_id: u32,
    depot_id: u32,
    failure: AuthorizationFailure,
}

impl CdnAuthorization for DepotAuthorization {
    fn token<'a>(&'a self, host: &'a str) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            if self.failure.throttled() {
                return None;
            }
            emit(
                "Diagnostic",
                "CDNAuthorization",
                serde_json::json!({"host": host}),
            );
            let mut cm = self.cm.lock().await;
            // Checked again under the lock: a request queued behind a throttled one must not
            // follow it to Steam.
            if self.failure.throttled() {
                return None;
            }
            match cm.cdn_auth(self.app_id, self.depot_id, host).await {
                Ok(token) => Some(token),
                Err(error) => {
                    self.failure.record(cm_error(error));
                    None
                }
            }
        })
    }
}

const THROTTLED: &str = "RateLimitExceeded";

/// The CM failure behind refused CDN tokens. Throttling is sticky: once Steam has throttled a
/// token request, no later failure replaces it and no further token is requested from any
/// server, and it decides how the run ends, so neither another server nor another round adds
/// to the limit on the account.
#[derive(Default)]
struct AuthorizationFailure(Mutex<Option<&'static str>>);

impl AuthorizationFailure {
    fn record(&self, code: &'static str) {
        let mut failure = self.lock();
        if *failure != Some(THROTTLED) {
            *failure = Some(code);
        }
    }

    fn throttled(&self) -> bool {
        self.get() == Some(THROTTLED)
    }

    fn get(&self) -> Option<&'static str> {
        *self.lock()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<&'static str>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// The code a failed download ends the round with.
fn download_failure(error: ContentError, authorization: Option<&'static str>) -> &'static str {
    let unauthorized = matches!(error, ContentError::Http(401 | 403));
    // Mapped first, so its diagnostic is still emitted when throttling decides the outcome.
    let content = content_error(error);
    match authorization {
        // Whatever the download failed with last, throttling ends the run.
        Some(THROTTLED) => THROTTLED,
        // Preserve CM failures so transient authorization failures reconnect.
        Some(code) if unauthorized => code,
        _ => content,
    }
}

async fn download(
    content: &ContentClient,
    plan: &DepotDownload<'_>,
    cancel: &CancelToken,
    progress: &Arc<Mutex<ProgressDisplay>>,
) -> std::result::Result<(), ContentError> {
    let display = Arc::clone(progress);
    let stopped = cancel.clone();
    content
        .download_depot(plan, cancel, move |progress| {
            // Disk workers report until they wind down; a cancelled run has no one to tell.
            if stopped.is_cancelled() {
                return;
            }
            let subtype = if progress.phase == DownloadPhase::Verifying {
                "Validated"
            } else {
                "Progress"
            };
            let mut display = display
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let bytes = if progress.phase == DownloadPhase::Verifying {
                progress
                    .verification_bytes
                    .unwrap_or(progress.completed_bytes)
            } else {
                progress.completed_bytes
            };
            let percent = if progress.total_bytes == 0 {
                0.0
            } else {
                (bytes as f64 / progress.total_bytes as f64 * 100.0).clamp(0.0, 100.0)
            };
            if let Some(percent) = display.update(subtype, percent) {
                emit("Info", subtype, format!("{percent:.2}"));
            }
        })
        .await
        .map(|_| ())
}

struct ProgressDisplay {
    last: Instant,
    subtype: &'static str,
    downloaded: f64,
    verified: f64,
}

impl Default for ProgressDisplay {
    fn default() -> Self {
        Self {
            last: Instant::now() - Duration::from_secs(1),
            subtype: "",
            downloaded: 0.0,
            verified: 0.0,
        }
    }
}

impl ProgressDisplay {
    fn update(&mut self, subtype: &'static str, percent: f64) -> Option<f64> {
        let previous = if subtype == "Validated" {
            &mut self.verified
        } else {
            &mut self.downloaded
        };
        if percent < *previous
            || (self.last.elapsed() < Duration::from_millis(100)
                && self.subtype == subtype
                && percent < 100.0)
        {
            return None;
        }
        *previous = percent;
        self.last = Instant::now();
        self.subtype = subtype;
        Some(percent)
    }
}

async fn authenticate(
    options: &mut Options,
    http: reqwest::Client,
    input: &mut mpsc::Receiver<Command>,
) -> Result<AuthTokens> {
    authenticate_with_client(options, &AuthClient::new(http), input, |subtype, data| {
        emit("Info", subtype, data);
    })
    .await
}

pub(crate) async fn authenticate_with_client(
    options: &mut Options,
    client: &AuthClient,
    input: &mut mpsc::Receiver<Command>,
    mut notify: impl FnMut(&str, &str),
) -> Result<AuthTokens> {
    if let Some(token) = options.refresh_token.take() {
        return AuthTokens::restore(options.username.clone(), token).map_err(|_| "TokenRejected");
    }
    let mut session = if options.qr {
        client.begin_qr().await
    } else {
        if options.password.is_empty() {
            notify("Password", "");
            return Err("InvalidCredentials");
        }
        client
            .begin_credentials(
                &options.username,
                options.password.expose(),
                options.remember,
            )
            .await
    }
    .map_err(auth_error)?;
    options.password.clear();
    let mut challenge = session.challenge_url().map(str::to_owned);
    if let Some(url) = &challenge {
        notify("QRCode", url);
    }
    let confirmations = session.allowed_confirmations();
    let mobile_approval = !options.qr
        && confirmations.iter().any(|item| {
            matches!(
                item,
                GuardType::DeviceConfirmation | GuardType::EmailConfirmation
            )
        });
    let code_kind = confirmations
        .iter()
        .filter(|_| !options.qr && !mobile_approval)
        .find_map(|confirmation| match *confirmation {
            kind @ (GuardType::DeviceCode | GuardType::EmailCode) => Some(kind),
            _ => None,
        });
    if let Some(kind) = code_kind {
        notify(code_prompt(kind), "");
    } else if mobile_approval {
        notify("MobileApp", "");
    } else if !options.qr && !confirmations.contains(&GuardType::None) {
        return Err("NotAllowed");
    }
    let expires = tokio::time::Instant::now() + Duration::from_secs(300);
    let mut next_poll = tokio::time::Instant::now() + session.polling_interval();
    let mut failures = 0;
    let mut codes = 0;
    // The codes already sent, so the same one never reaches Steam twice.
    let mut submitted: Vec<Zeroizing<String>> = Vec::new();
    let mut accepted = false;
    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(expires) => return Err("ConnectionTimeout"),
            command = input.recv() => match command {
                // Once Steam has accepted a code, further input is ignored: one submission per
                // code the user typed, and none after the one that worked.
                Some(Command::Input { value }) if !accepted => {
                    let kind = code_kind.ok_or("NotAllowed")?;
                    codes += 1;
                    let code = Zeroizing::new(value.expose().trim().to_ascii_uppercase());
                    // A local comparison of the user's own codes, with no remote observer, so
                    // its timing doesn't matter.
                    let result = if submitted.iter().any(|earlier| **earlier == *code) {
                        Err(AuthError::GuardRejected)
                    } else {
                        let result = client.submit_guard(&session, &code, kind).await;
                        submitted.push(code);
                        result
                    };
                    match result {
                        Ok(()) => accepted = true,
                        // A mistyped code leaves the auth session open, so ask the user for
                        // another, as SteamKit and node-steam-session do; nothing is resent on
                        // its own. Sending the same prompt again reopens the host's code dialog.
                        // Every other failure, throttling included, ends the login at once.
                        Err(AuthError::GuardRejected) if codes < GUARD_CODE_ATTEMPTS => notify(code_prompt(kind), ""),
                        Err(error) => return Err(auth_error(error)),
                    }
                }
                Some(Command::Input { .. }) => {}
                _ => return Err("NotCompleted"),
            },
            _ = tokio::time::sleep_until(next_poll) => {
                match client.poll(&mut session).await {
                    Ok(Some(tokens)) => return Ok(tokens),
                    Ok(None) => failures = 0,
                    // Only the failures retried before; a Steam answer such as Busy or
                    // ServiceUnavailable ends the login instead of adding polls.
                    Err(AuthError::Network | AuthError::Http { status: 500..=599 }) if failures < 3 => failures += 1,
                    Err(error) => return Err(auth_error(error)),
                }
                if session.challenge_url() != challenge.as_deref() {
                    challenge = session.challenge_url().map(str::to_owned);
                    if let Some(url) = &challenge { notify("QRCode", url); }
                }
                next_poll = tokio::time::Instant::now() + session.polling_interval().max(Duration::from_secs(1 << failures));
            }
        }
    }
}

/// Wrong Steam Guard codes accepted in one login, the last one included.
const GUARD_CODE_ATTEMPTS: u32 = 3;

fn code_prompt(kind: GuardType) -> &'static str {
    if kind == GuardType::EmailCode {
        "Guard"
    } else {
        "2FA"
    }
}

fn auth_error(error: AuthError) -> &'static str {
    match error {
        AuthError::CredentialsRejected
        | AuthError::InvalidCredentialsInput
        | AuthError::GuardRejected => "InvalidCredentials",
        AuthError::Expired => "TokenRejected",
        AuthError::Network | AuthError::Unavailable | AuthError::Http { .. } => "ConnectionError",
        AuthError::RateLimited => "RateLimitExceeded",
        AuthError::Steam { result: 15 } => "AccessDenied",
        // Steam's answer didn't fit what this client expects: a bug to report, not a refusal.
        AuthError::Protocol => "SteamLib",
        AuthError::UnsupportedConfirmation
        | AuthError::AgreementRequired
        | AuthError::Steam { .. } => "NotAllowed",
    }
}

fn cm_error(error: CmError) -> &'static str {
    match error {
        CmError::Timeout => "ConnectionTimeout",
        CmError::Disconnected | CmError::Directory(_) => "ConnectionError",
        CmError::NoContentServer => "NoServer",
        CmError::Rejected {
            result: 5 | 63 | 65 | 85 | 88,
            ..
        } => "TokenRejected",
        // Revoked, Expired, InvalidSignature: a token Steam no longer accepts at sign-in, as
        // DepotDownloader's Steam3Session treats them.
        CmError::Rejected {
            action: "backend.steam.cm.action.signIn",
            result: 26 | 27 | 121,
        } => "TokenRejected",
        // Throttling ends the run at once: reconnecting and signing in again would add to the
        // limit on the account.
        CmError::Rejected { result, .. } if crate::throttling(result) => THROTTLED,
        // Each CM round signs in again, so at sign-in only FileNotFound, Timeout and
        // ServiceUnavailable (retried before this fork's changes) and TryAnotherCM (Steam asking
        // for another server, as DepotDownloader handles it) lead to another sign-in. A
        // transport error in a reply carries the action of the request it answers, so one in
        // the logon's reply counts as a sign-in failure.
        CmError::Rejected {
            action: "backend.steam.cm.action.signIn",
            result: 9 | 16 | 20 | 48,
        } => "ConnectionError",
        // Any other transient answer there ends the run without another sign-in, and without
        // the host forgetting a session that may still work.
        CmError::Rejected {
            action: "backend.steam.cm.action.signIn",
            result: 2 | 3 | 10 | 35 | 36 | 37 | 38 | 55,
        } => "NotCompleted",
        // After sign-in, NoConnection, FileNotFound, Busy, Timeout, ServiceUnavailable,
        // ConnectFailed, HandshakeFailed, IOFailure, RemoteDisconnect, TryAnotherCM,
        // RemoteCallFailed and Fail say nothing about the account. They feed only the existing
        // bounded CM rounds in `run`; reporting them as a refusal would make the host forget a
        // working session.
        CmError::Rejected {
            action:
                "backend.steam.cm.action.depot"
                | "backend.steam.cm.action.manifest"
                | "backend.steam.cm.action.contentRequest",
            result: 2,
        } => "ConnectionError",
        CmError::Rejected {
            result: 3 | 9 | 10 | 16 | 20 | 35 | 36 | 37 | 38 | 48 | 55,
            ..
        } => "ConnectionError",
        CmError::Rejected { action, .. } if action.ends_with("manifest") => "NoManifestCode",
        CmError::Rejected { result: 15, .. } => "AccessDenied",
        CmError::Rejected { .. } => "NotAllowed",
        CmError::Protocol(_) => "SteamLib",
    }
}

fn content_error(error: ContentError) -> &'static str {
    if let ContentError::InvalidData(reason) = &error {
        emit("Diagnostic", "ContentFailure", reason);
    }
    match error {
        ContentError::Network => "ConnectionError",
        ContentError::Http(401) => "401",
        // A CDN's refusal, not Steam's verdict on the account: kept apart from AccessDenied so
        // the host doesn't forget a working session over it.
        ContentError::Http(403) => "ContentDenied",
        ContentError::Http(404) => "404",
        ContentError::Http(_) => "ConnectionError",
        ContentError::InvalidData(_)
        | ContentError::UnsafePath(_)
        | ContentError::UnsupportedSymlink(_) => "InvalidManifest",
        ContentError::Io(_) => "DirectoryCreate",
        ContentError::Cancelled | ContentError::AlreadyDownloading => "NotCompleted",
        ContentError::UnpinnedManifest => "UnpinnedManifest",
    }
}

fn retryable(code: &str) -> bool {
    matches!(code, "ConnectionError" | "ConnectionTimeout" | "NoServer")
}

#[cfg(test)]
mod progress_tests {
    use super::*;

    #[test]
    fn cdn_retry_never_resets_download_progress() {
        let mut display = ProgressDisplay::default();
        assert_eq!(display.update("Progress", 42.0), Some(42.0));
        display.last -= Duration::from_secs(1);
        assert_eq!(display.update("Progress", 0.0), None);
        assert_eq!(display.update("Progress", 20.0), None);
        assert_eq!(display.update("Progress", 43.0), Some(43.0));
        assert_eq!(display.update("Validated", 0.0), Some(0.0));
    }

    #[test]
    fn only_a_remembered_session_leaves_the_process_and_every_fresh_one_is_held() {
        use serde_json::json;
        let handling = |announce, hold| TokenHandling { announce, hold };
        for (extra, expected) in [
            (json!({ "qr": true }), handling(false, true)),
            (json!({ "qr": true, "remember": false }), handling(false, true)),
            (json!({ "username": "u", "password": "p" }), handling(false, true)),
            (json!({ "username": "u", "password": "p", "remember": true }), handling(true, true)),
            (json!({ "username": "u", "refreshToken": "t", "remember": true }), handling(true, false)),
            (json!({ "username": "u", "refreshToken": "t" }), handling(false, false)),
        ] {
            let mut value = json!({
                "app": 620980, "depot": 620981, "manifest": "1", "directory": "/tmp/game",
            });
            value
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let options: Options = serde_json::from_value(value).unwrap();
            assert_eq!(token_handling(&options), expected, "{extra}");
        }
    }

    #[tokio::test]
    async fn an_unpinned_manifest_is_refused_before_signing_in() {
        let options: Options = serde_json::from_value(serde_json::json!({
            "app": 620980, "depot": 620981, "manifest": "1", "directory": std::env::temp_dir(),
            "username": "fixture-user", "password": "fixture-password",
        }))
        .unwrap();
        let (_commands, mut input) = mpsc::channel(1);
        let session = PendingSession::default();
        let result = run(options, &mut input, &CancelToken::new(), &session).await;
        assert_eq!(result, Err("UnpinnedManifest"));
        assert!(session.lock().is_none(), "no Steam session was started");
    }

    #[tokio::test]
    async fn a_session_handed_to_the_host_is_not_revoked() {
        let tokens = AuthTokens {
            account_name: "fixture-user".into(),
            steam_id: 76_561_197_960_265_729,
            refresh_token: String::from("fixture-refresh").into(),
            access_token: String::from("fixture-access").into(),
        };
        let session = PendingSession::default();
        assert!(matches!(session.revoke().await, Revocation::NotNeeded));
        // Building a client opens no connection; with the token released, none is ever made.
        session.hold(AuthClient::new(crate::network::client().unwrap()), &tokens);
        assert!(session.lock().is_some());
        hand_over(&session, false);
        assert!(session.lock().is_some(), "an unwritten announcement must leave it to be revoked");
        hand_over(&session, true);
        assert!(session.lock().is_none());
        assert!(matches!(session.revoke().await, Revocation::NotNeeded));
    }

    #[test]
    fn the_session_line_keeps_the_hosts_field_names() {
        let line = serde_json::to_value(Authenticated {
            username: "fixture-user",
            refresh_token: "fixture-refresh",
        })
        .unwrap();
        assert_eq!(
            line,
            serde_json::json!({ "username": "fixture-user", "refreshToken": "fixture-refresh" })
        );
    }

    #[test]
    fn rate_limits_and_protocol_faults_are_reported_as_such() {
        assert_eq!(auth_error(AuthError::RateLimited), "RateLimitExceeded");
        assert_eq!(auth_error(AuthError::Unavailable), "ConnectionError");
        assert_eq!(auth_error(AuthError::Protocol), "SteamLib");
        assert_eq!(auth_error(AuthError::Steam { result: 15 }), "AccessDenied");
        assert_eq!(auth_error(AuthError::Steam { result: 2 }), "NotAllowed");
        assert_eq!(auth_error(AuthError::GuardRejected), "InvalidCredentials");
        let rejected = |action, result| CmError::Rejected { action, result };
        for (error, code) in [
            (rejected("backend.steam.cm.action.signIn", 84), "RateLimitExceeded"),
            (rejected("backend.steam.cm.action.manifest", 87), "RateLimitExceeded"),
            (rejected("backend.steam.cm.action.signIn", 88), "TokenRejected"),
            (rejected("backend.steam.cm.action.signIn", 27), "TokenRejected"),
            (rejected("backend.steam.cm.action.signIn", 121), "TokenRejected"),
            (rejected("backend.steam.cm.action.manifest", 15), "NoManifestCode"),
            (rejected("backend.steam.cm.action.depot", 15), "AccessDenied"),
            (rejected("backend.steam.cm.action.depot", 27), "NotAllowed"),
            (rejected("backend.steam.cm.action.contentRequest", 7), "NotAllowed"),
            (rejected("backend.steam.cm.action.depot", 2), "ConnectionError"),
            (rejected("backend.steam.cm.action.manifest", 2), "ConnectionError"),
            (rejected("backend.steam.cm.action.contentRequest", 2), "ConnectionError"),
        ] {
            assert_eq!(cm_error(error), code);
        }
        // A transport error carries the action of the request it answers, so these are all the
        // actions a CM failure can name.
        let sign_in = ["backend.steam.cm.action.signIn"];
        let after_sign_in = [
            "backend.steam.cm.action.depot",
            "backend.steam.cm.action.manifest",
            "backend.steam.cm.action.contentRequest",
        ];
        let actions: Vec<_> = sign_in
            .iter()
            .chain(&after_sign_in)
            .chain(&["backend.steam.cm.action.loggedOff"])
            .copied()
            .collect();
        // After sign-in, transient answers feed the existing CM rounds. Every service call,
        // the manifest request code's included, reports its failures as contentRequest; the
        // manifest action only names a code of zero.
        for result in [2, 3, 9, 10, 16, 20, 35, 36, 37, 38, 48, 55] {
            for action in after_sign_in {
                let code = cm_error(rejected(action, result));
                assert_eq!(code, "ConnectionError", "{action} {result}");
                assert!(retryable(code));
            }
        }
        // At sign-in only these lead to another sign-in; the rest end the run without the host
        // forgetting the session.
        for action in sign_in {
            for result in [9, 16, 20, 48] {
                assert_eq!(cm_error(rejected(action, result)), "ConnectionError", "{action} {result}");
            }
            for result in [2, 3, 10, 35, 36, 37, 38, 55] {
                let code = cm_error(rejected(action, result));
                assert_eq!(code, "NotCompleted", "{action} {result}");
                assert!(!retryable(code));
            }
        }
        // Throttling is never transient: it ends the run at once, without another sign-in.
        for result in [25, 84, 87, 95, 96, 97, 131] {
            for &action in &actions {
                assert_eq!(cm_error(rejected(action, result)), "RateLimitExceeded", "{action} {result}");
            }
        }
        assert!(!retryable("RateLimitExceeded"));
        // Dropped connections and timeouts still feed the existing CM rounds.
        assert_eq!(cm_error(CmError::Disconnected), "ConnectionError");
        assert_eq!(cm_error(CmError::Timeout), "ConnectionTimeout");
        assert!(retryable("ConnectionError") && retryable("ConnectionTimeout"));
    }

    #[test]
    fn cdn_token_throttling_is_sticky_and_decides_the_outcome() {
        let failure = AuthorizationFailure::default();
        failure.record("ConnectionError");
        assert!(!failure.throttled());
        assert_eq!(
            download_failure(ContentError::Http(403), failure.get()),
            "ConnectionError"
        );
        failure.record(cm_error(CmError::Rejected {
            action: "backend.steam.cm.action.contentRequest",
            result: 84,
        }));
        // A later failure, such as a dropped connection, can't turn throttling into a retry.
        failure.record(cm_error(CmError::Disconnected));
        assert!(failure.throttled());
        assert_eq!(failure.get(), Some("RateLimitExceeded"));
        for error in [
            ContentError::Http(403),
            ContentError::Http(401),
            ContentError::Network,
            ContentError::Http(503),
        ] {
            let code = download_failure(error, failure.get());
            assert_eq!(code, "RateLimitExceeded");
            assert!(!retryable(code));
        }
        assert_eq!(download_failure(ContentError::Network, None), "ConnectionError");
    }

    #[tokio::test]
    async fn no_cdn_token_is_requested_once_steam_has_throttled_one() {
        async fn requests_sent(throttled: bool) -> (usize, Option<&'static str>) {
            let (cm, sent) = SteamConnection::detached();
            let authorization = DepotAuthorization {
                cm: AsyncMutex::new(cm),
                app_id: 620980,
                depot_id: 620981,
                failure: AuthorizationFailure::default(),
            };
            if throttled {
                authorization.failure.record(THROTTLED);
            }
            assert!(authorization.token("cdn.example").await.is_none());
            // Lets the counting task drain anything that was sent.
            for _ in 0..100 {
                tokio::task::yield_now().await;
            }
            (
                sent.load(std::sync::atomic::Ordering::SeqCst),
                authorization.failure.get(),
            )
        }
        // Unthrottled, the token request goes to the CM, and its failure is recorded.
        assert_eq!(requests_sent(false).await, (1, Some("ConnectionError")));
        assert_eq!(requests_sent(true).await, (0, Some(THROTTLED)));
    }

    #[test]
    fn a_cdn_refusal_is_not_reported_as_steam_denying_the_account() {
        assert_eq!(content_error(ContentError::Http(403)), "ContentDenied");
        assert_ne!(content_error(ContentError::Http(403)), "AccessDenied");
        assert!(!retryable("ContentDenied"));
    }
}
