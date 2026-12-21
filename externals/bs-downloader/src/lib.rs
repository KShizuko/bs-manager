mod atomic_file;
mod auth;
mod cm;
mod content;
mod install;
mod message;
mod network;
mod proto;
pub mod protocol;
pub mod runner;
pub mod secret;
pub mod transfer;
mod verification;

/// Steam's throttling EResults: LimitExceeded, RateLimitExceeded, AccountLoginDeniedThrottle,
/// AccountLimitExceeded, AccountActivityLimitExceeded, PhoneActivityLimitExceeded, TryLater.
/// Any of them ends the run at once: retrying, reconnecting or signing in again would add to the
/// limit on the account.
fn throttling(result: i32) -> bool {
    matches!(result, 25 | 84 | 87 | 95 | 96 | 97 | 131)
}

fn os_type() -> u32 {
    if cfg!(target_os = "windows") {
        20
    } else {
        (-203_i32) as u32
    }
}
