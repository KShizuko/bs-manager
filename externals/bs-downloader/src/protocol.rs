use crate::{secret::Secret, transfer::CancelToken};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};
use tokio::sync::mpsc;
use zeroize::Zeroizing;

pub const VERSION: u8 = 1;
const MAX_COMMAND: u64 = 128 * 1024;
#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Start { version: u8, options: Options },
    /// A Steam Guard code.
    Input { value: Secret },
    Cancel,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    pub app: u32,
    pub depot: u32,
    pub manifest: String,
    pub directory: PathBuf,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: Secret,
    pub refresh_token: Option<Secret>,
    #[serde(default)]
    pub qr: bool,
    /// Keep the Steam session for later downloads. Missing means no, so a host that does not ask
    /// never receives a long-lived token.
    #[serde(default)]
    pub remember: bool,
}

impl Options {
    pub fn manifest_id(&self) -> Result<u64, &'static str> {
        if self.app != 620980 || self.depot != 620981 || !self.directory.is_absolute() {
            return Err("InvalidManifest");
        }
        self.manifest
            .parse::<u64>()
            .ok()
            .filter(|id| *id > 0)
            .ok_or("InvalidManifest")
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Event<'a, T: Serialize> {
    version: u8,
    #[serde(rename = "type")]
    kind: &'a str,
    sub_type: &'a str,
    data: T,
}

/// A failed write no longer exits on the spot: the process first has to revoke a session nobody
/// else holds, and its workers must stop cleanly. It cancels the run instead, later lines are
/// dropped, and main exits with failure once that work is done.
struct Output {
    lost: AtomicBool,
    on_lost: OnceLock<CancelToken>,
}

impl Output {
    const fn new() -> Self {
        Self {
            lost: AtomicBool::new(false),
            on_lost: OnceLock::new(),
        }
    }

    fn write(&self, out: &mut impl Write, line: Option<&[u8]>) {
        if self.lost.load(Ordering::Acquire) {
            return;
        }
        let written = match line {
            Some(line) => out.write_all(line).is_ok() && out.flush().is_ok(),
            None => false,
        };
        if !written {
            self.lost.store(true, Ordering::Release);
            if let Some(cancel) = self.on_lost.get() {
                cancel.cancel();
            }
        }
    }
}

static OUTPUT: Output = Output::new();

/// Registers the run to cancel when the host stops reading.
pub fn cancel_on_output_lost(cancel: CancelToken) {
    let _ = OUTPUT.on_lost.set(cancel);
}

/// True once a line could not be written; nothing written since has reached the host.
pub fn output_lost() -> bool {
    OUTPUT.lost.load(Ordering::Acquire)
}

pub fn emit(kind: &str, sub_type: &str, data: impl Serialize) {
    let event = Event {
        version: VERSION,
        kind,
        sub_type,
        data,
    };
    let line = serialize_line(&event);
    OUTPUT.write(
        &mut std::io::stdout().lock(),
        line.as_deref().map(Vec::as_slice),
    );
}

/// Session/Authenticated carries the refresh token, so every line is wiped once written. It is
/// measured first and built in a buffer of exactly that size: a growing buffer would leave
/// copies behind in the allocations it outgrew.
fn serialize_line(value: &impl Serialize) -> Option<Zeroizing<Vec<u8>>> {
    struct Counter(usize);
    impl Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter(0);
    serde_json::to_writer(&mut counter, value).ok()?;
    let mut line = Zeroizing::new(Vec::with_capacity(counter.0 + 1));
    serde_json::to_writer(&mut *line, value).ok()?;
    line.push(b'\n');
    Some(line)
}

pub fn input(cancel: CancelToken) -> mpsc::Receiver<Command> {
    let (tx, rx) = mpsc::channel(8);
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        loop {
            // The start command carries the password or refresh token, an input command a Steam
            // Guard code. The line is wiped when dropped, and its buffer is sized for the longest
            // line read, so it never reallocates and leaves no unwiped copy behind.
            let mut line = Zeroizing::new(String::with_capacity(MAX_COMMAND as usize + 1));
            let result = (&mut stdin).take(MAX_COMMAND + 1).read_line(&mut line);
            if !matches!(result, Ok(size) if size > 0 && size <= MAX_COMMAND as usize) {
                cancel.cancel();
                break;
            }
            match serde_json::from_str::<Command>(&line) {
                Ok(Command::Cancel) => {
                    cancel.cancel();
                    break;
                }
                Ok(command) => {
                    if tx.try_send(command).is_err() {
                        cancel.cancel();
                        break;
                    }
                }
                Err(_) => {
                    cancel.cancel();
                    break;
                }
            }
        }
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Pipe {
        broken: bool,
        writes: usize,
    }

    impl Write for Pipe {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.writes += 1;
            if self.broken {
                Err(std::io::ErrorKind::BrokenPipe.into())
            } else {
                Ok(buf.len())
            }
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_lost_host_cancels_the_run_and_later_lines_are_dropped() {
        let output = Output::new();
        let cancel = CancelToken::new();
        let _ = output.on_lost.set(cancel.clone());
        let mut pipe = Pipe {
            broken: false,
            writes: 0,
        };
        output.write(&mut pipe, Some(b"first\n"));
        assert!(!output.lost.load(Ordering::Acquire) && !cancel.is_cancelled());
        pipe.broken = true;
        output.write(&mut pipe, Some(b"token\n"));
        assert!(output.lost.load(Ordering::Acquire) && cancel.is_cancelled());
        let writes = pipe.writes;
        pipe.broken = false;
        output.write(&mut pipe, Some(b"later\n"));
        assert_eq!(pipe.writes, writes);
    }

    #[test]
    fn output_lines_are_built_without_reallocating() {
        let line = serialize_line(&Event {
            version: VERSION,
            kind: "Session",
            sub_type: "Authenticated",
            data: serde_json::json!({ "username": "u", "refreshToken": "x".repeat(5000) }),
        })
        .unwrap();
        assert_eq!(line.last(), Some(&b'\n'));
        // Exactly the measured size: the buffer never grew, so no outgrown copy is left behind.
        assert_eq!(line.len(), line.capacity());
    }

    #[test]
    fn credentials_in_commands_are_held_as_secrets() {
        let command: Command = serde_json::from_str(r#"{"command":"start","version":1,"options":{"app":620980,"depot":620981,"manifest":"1","directory":"/tmp/game","username":"u","password":"fixture-password","refreshToken":"fixture-token"}}"#).unwrap();
        let Command::Start { options, .. } = command else {
            panic!()
        };
        assert_eq!(options.password.expose(), "fixture-password");
        assert_eq!(
            options.refresh_token.as_ref().map(Secret::expose),
            Some("fixture-token")
        );
        let command: Command =
            serde_json::from_str(r#"{"command":"input","value":"ABCDE"}"#).unwrap();
        let Command::Input { value } = command else {
            panic!()
        };
        assert_eq!(value.expose(), "ABCDE");
    }

    #[test]
    fn manifest_ids_are_lossless_strings_and_commands_are_strict() {
        let command: Command = serde_json::from_str(r#"{"command":"start","version":1,"options":{"app":620980,"depot":620981,"manifest":"18446744073709551615","directory":"/tmp/game"}}"#).unwrap();
        let Command::Start { options, .. } = command else {
            panic!()
        };
        assert_eq!(options.manifest.parse::<u64>().unwrap(), u64::MAX);
        assert!(!options.remember);
        assert!(
            serde_json::from_str::<Command>(
                r#"{"command":"start","version":1,"options":{"app":620980,"depot":620981,"manifest":"1","directory":"/tmp/game","remember":"yes"}}"#
            )
            .is_err()
        );
        assert!(
            serde_json::from_str::<Command>(
                r#"{"command":"input","value":"code","unexpected":true}"#
            )
            .is_err()
        );
    }
}
