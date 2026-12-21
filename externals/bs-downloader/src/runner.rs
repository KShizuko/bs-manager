use crate::{
    auth::{AuthClient, AuthError, AuthTokens, GuardType},
    cm::{CmError, SteamConnection},
    content::{CdnAuthorization, ContentClient, ContentError, DepotDownload},
    protocol::{Command, Options, emit},
    transfer::{CancelToken, DownloadPhase},
};
use futures_util::future::BoxFuture;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex as AsyncMutex, mpsc};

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
            cm.log_on(&tokens.account_name, tokens.steam_id, &tokens.refresh_token, options.remember).await.map_err(cm_error)?;
            if !announced {
                if handling.announce {
                    emit("Session", "Authenticated", serde_json::json!({ "username": tokens.account_name, "refreshToken": tokens.refresh_token }));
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
                failure: Mutex::new(None),
            };
            let plan = DepotDownload { depot_id: options.depot, manifest_id: manifest, request_code: code,
                depot_key: key, servers, authorization: Some(&authorization),
                destination: options.directory.clone(), cached_manifest: cached };
            match download(&content, &plan, cancel, &progress).await {
                Ok(()) => Ok(()),
                Err(error) => {
                    let authorization_failure = *authorization.failure.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                    let code = match error {
                        // Preserve CM failures so transient authorization failures reconnect.
                        ContentError::Http(401 | 403) => authorization_failure.unwrap_or_else(|| content_error(error)),
                        _ => content_error(error),
                    };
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
    refresh_token: String,
    access_token: String,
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
            .revoke(&held.refresh_token, &held.access_token)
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
    failure: Mutex<Option<&'static str>>,
}

impl CdnAuthorization for DepotAuthorization {
    fn token<'a>(&'a self, host: &'a str) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            emit(
                "Diagnostic",
                "CDNAuthorization",
                serde_json::json!({"host": host}),
            );
            match self
                .cm
                .lock()
                .await
                .cdn_auth(self.app_id, self.depot_id, host)
                .await
            {
                Ok(token) => Some(token),
                Err(error) => {
                    *self
                        .failure
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(cm_error(error));
                    None
                }
            }
        })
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
            .begin_credentials(&options.username, &options.password, options.remember)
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
        notify(
            if kind == GuardType::EmailCode {
                "Guard"
            } else {
                "2FA"
            },
            "",
        );
    } else if mobile_approval {
        notify("MobileApp", "");
    } else if !options.qr && !confirmations.contains(&GuardType::None) {
        return Err("NotAllowed");
    }
    let expires = tokio::time::Instant::now() + Duration::from_secs(300);
    let mut next_poll = tokio::time::Instant::now() + session.polling_interval();
    let mut failures = 0;
    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(expires) => return Err("ConnectionTimeout"),
            command = input.recv() => match command {
                Some(Command::Input { value }) => {
                    let kind = code_kind.ok_or("NotAllowed")?;
                    client.submit_guard(&session, &value, kind).await.map_err(auth_error)?;
                }
                _ => return Err("NotCompleted"),
            },
            _ = tokio::time::sleep_until(next_poll) => {
                match client.poll(&mut session).await {
                    Ok(Some(tokens)) => return Ok(tokens),
                    Ok(None) => failures = 0,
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

fn auth_error(error: AuthError) -> &'static str {
    match error {
        AuthError::CredentialsRejected
        | AuthError::InvalidCredentialsInput
        | AuthError::GuardRejected => "InvalidCredentials",
        AuthError::Expired => "TokenRejected",
        AuthError::Network | AuthError::Http { .. } => "ConnectionError",
        AuthError::RateLimited => "ConnectionTimeout",
        _ => "NotAllowed",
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
        CmError::Rejected { action, .. } if action.ends_with("manifest") => "NoManifestCode",
        CmError::Rejected { result: 15, .. } => "AccessDenied",
        CmError::Rejected {
            result: 9 | 16 | 20 | 25 | 84,
            ..
        } => "ConnectionError",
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
        ContentError::Http(403) => "AccessDenied",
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
            refresh_token: "fixture-refresh".into(),
            access_token: "fixture-access".into(),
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
}
