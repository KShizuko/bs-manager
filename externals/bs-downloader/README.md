# bs-downloader

BSManager's Rust Steam downloader. It downloads the requested manifest of Beat
Saber's Windows depot, including when BSManager runs on Linux with Proton. It does
not select the latest Steam branch or require Steam, SteamCMD or .NET to be installed.
Steam still checks the account's access to the depot and manifest.

## Build

`assets/scripts/bs-downloader.exe` is committed as a release build, like BSManager's
other Windows executables. Starting or building BSManager on Windows uses this
binary without compiling Rust.

`pnpm run build-rust-scripts` compiles with `--release --locked` and copies the binary
to `assets/scripts`. Run it after changing the downloader and include the updated
Windows executable in the commit.
Rust 1.93.1, a C toolchain and CMake are required for compilation. `Cargo.lock` is
committed.

On Linux, build the downloader before the first `pnpm start` or `pnpm run build`
and after Rust changes. The Linux binary remains generated per architecture;
this fork's CI (`.github/workflows/ci.yml`) builds it for arm64 before packaging or
running binary tests.

Windows uses the native Rust MSVC toolchain. Linux builds use musl for x86-64 or
ARM64, with rustls and bundled certificate roots, avoiding dependencies on the
host's glibc or OpenSSL versions. For an Ubuntu build host:

```sh
sudo apt-get install build-essential musl-tools cmake
rustup target add x86_64-unknown-linux-musl
pnpm run build-rust-scripts
```

For ARM64, use an ARM64 build host and `aarch64-unknown-linux-musl`. A deliberate
target override is available as `BS_DOWNLOADER_TARGET`. The build host must have
the compiler/linker for that target. Consumer distributions such as Ubuntu,
ChimeraOS and CachyOS do not need Rust or these development packages.

The Windows executable can also be cross-compiled on Linux with MinGW-w64 and
`rustup target add x86_64-pc-windows-gnu`. From this directory, run
`cargo build --release --locked --target x86_64-pc-windows-gnu`, then copy
`target/x86_64-pc-windows-gnu/release/bs-downloader.exe` to `assets/scripts` at the
repository root. Check that it imports only Windows system DLLs and validate it
on Windows or Wine before replacing the committed executable.

The existing Electron packages include the binary. Flatpak runs it inside the
same sandbox and uses the application's existing network and filesystem grants.

## Host protocol

One process owns one download. UTF-8 JSON records, separated by newlines, travel
over stdin/stdout. Passwords and tokens never appear in command-line arguments.
The first command is:

```json
{"command":"start","version":1,"options":{"app":620980,"depot":620981,"manifest":"1234567890123456789","directory":"/absolute/game/path","username":"account","password":"password","qr":false}}
```

`manifest` is a decimal string to preserve all 64 bits in JavaScript. Alternatively,
send a saved `refreshToken`, or `qr: true`. `remember: true` asks to keep the Steam
session for later downloads; it is false when missing. Guard replies use
`{"command":"input","value":"ABCDE"}`. If Steam refuses a code as mistyped
(InvalidLoginAuthCode for an email code, TwoFactorCodeMismatch for an authenticator code, as
SteamKit and node-steam-session handle it) or it isn't five letters or digits (refused without
asking Steam, but still one of the three attempts), the same `Info/Guard` or `Info/2FA` prompt
is sent again, up to three codes per login; the third wrong code, and every other failure, ends
the login. Each code the user types is sent at most once:
nothing is resent on its own, a code typed again (after trimming and uppercasing) counts as
wrong without reaching Steam, and input after Steam accepted a code is ignored. Throttling at
any point ends the login at once. `{"command":"cancel"}` or stdin EOF
cancels network and disk work. The host waits for exit before starting a replacement
process and force-terminates an unresponsive process after five seconds.

Every response has `version`, `type`, `subType` and `data`. Info/Error/Warning events
map to the existing frontend contract. `Session/Authenticated` carries the refresh
token, is sent only with `remember: true` and is consumed only by the Electron
backend. Diagnostic events identify authentication, CM, authorization
and CDN failures without logging passwords, tokens or QR challenges. `Info/QRCode` carries the
challenge URL in its parsed, normalized form; it must be `https://s.team/q/...` with no user,
password, non-default port, query or fragment.

Error codes are all in the host's allow-list (`DepotDownloaderErrorEvent`) and translated.
Nothing here may put the Steam account at risk, so no authentication call is retried on its own
and throttling is never mistaken for a transient failure. Steam's throttling answers
(LimitExceeded, RateLimitExceeded, AccountLoginDeniedThrottle, AccountLimitExceeded,
AccountActivityLimitExceeded, PhoneActivityLimitExceeded, TryLater) end the run at once with
`Error/RateLimitExceeded`, from the authentication API and the CM alike, including a CM logoff
(ClientLoggedOff) carrying one, even one that arrives between requests; any other logoff is a
disconnection. Once a CDN token request
has been throttled, no further token is requested from any server, and the run ends with
`RateLimitExceeded` whatever the download failed with last. NoConnection, Busy,
Timeout and ServiceUnavailable from the authentication API end the login as `ConnectionError`.
After the CM sign-in, Fail, NoConnection, FileNotFound, Busy, Timeout, ServiceUnavailable,
ConnectFailed, HandshakeFailed, IOFailure, RemoteDisconnect, TryAnotherCM and RemoteCallFailed
are `ConnectionError` and feed only the existing three connection rounds (2 s and 4 s apart),
each of which signs in again. At the sign-in itself (a transport error in the logon's reply
included) only FileNotFound, Timeout, ServiceUnavailable and TryAnotherCM do; the other
transient answers end the run with `NotCompleted`, which neither retries nor makes the host
forget the session. A transport error in any other reply counts as a failure of that request.
A sign-in refused with Revoked, Expired or InvalidSignature is `TokenRejected`, as
DepotDownloader treats them. A CDN's HTTP 403 is `ContentDenied`, kept apart from Steam's
`AccessDenied` because it says nothing about the account. An answer the downloader can't parse
is `SteamLib`.

Success requires both `Info/Finished` and exit code zero. An unexpected process
exit, malformed response or unfinished output is an error. BSManager writes final
installation metadata only after confirmed success.

## Sessions and network

The host stores remembered refresh tokens with Electron safeStorage. Passwords
are never persisted. Linux needs an available secret store such as Secret Service
or KWallet for persistence; the `basic_text` fallback is refused. Downloads still
work without a secret store, but the user must sign in again. A saved session
stays while the store is unavailable (KWallet in Gaming Mode, say) and is used
again once it is back. While the store is available, a token that is missing or
doesn't decrypt is forgotten; other read errors fail the download and keep it.
The host forgets a session only when Steam refuses it
(`TokenRejected`, `InvalidCredentials`, `AccessDenied`, `NotAllowed`, or an
`Info/Password` request), not after network, CDN, disk or manifest errors. A token
that arrives after the user logged out is discarded. Existing
DepotDownloader session files are not imported, so the first download after
migration requires signing in again. They are not deleted either: DepotDownloader
kept them in .NET isolated storage (`account.config`), under directory names the
.NET runtime derives, which BSManager doesn't know.

Without `remember`, a fresh login's token never leaves the process. A password
login asks Steam for an ephemeral session. A QR login cannot ask: the approving
phone chooses the persistence. Either way, the downloader revokes the refresh token
with `IAuthenticationService/RevokeToken` (action Permanent, four-second limit) when
the download finishes, fails or is cancelled. With `remember`, a fresh token is
revoked the same way if the run ends before `Session/Authenticated` handed it to
the host. A token the host supplied as `refreshToken` is never revoked by the
downloader.

Revocation is best effort and doesn't change the download's result. For a
finished or failed download, a failure is reported as `Warning/SessionNotRevoked`,
and the user can then remove the session from the Steam account's authorized
devices. After a cancel the host no longer listens, so a failure there goes
unreported, and the host's five-second termination can cut it short. If the host
stops reading stdout, the downloader cancels the run, revokes and exits with
failure; a token whose `Session/Authenticated` line could not be written is
revoked too. The host only asks for `remember` when safeStorage can keep the
token. A token that Steam issues at the instant of a cancel, or that fails the poll
response's checks, is not revoked either; it never leaves the process.

A saved `refreshToken` is checked before use: its JWT must name an individual Steam ID, include
the `client` audience and not expire within the next minute (`exp`). Otherwise the run ends with
`Error/TokenRejected` before connecting, and the host asks the user to sign in again. The
signature is left to Steam.

HTTPS authentication, CM WebSockets and CDN requests share a proxy-aware HTTP
transport. It inherits HTTP_PROXY, HTTPS_PROXY, ALL_PROXY and NO_PROXY, including
their lowercase forms. The host also forwards BSManager's configured Windows
proxy. HTTP(S) and SOCKS proxies are supported. TLS verification remains enabled.

CM requests are sequential, and the connection queues only the reply to the latest one,
recognised by its type and job ID (the logon's by type alone). Everything else a CM sends is
dropped, a queued reply is a copy of at most 1 MiB, and at most four replies are queued, so
whatever a CM sends, the queue holds at most 4 MiB. The replies used here are far smaller: a
logon response, a depot key, a manifest request code, a CDN token, or up to 30 CDN server
entries of a few hundred bytes each. A larger reply, or a fifth one, ends the run as
`SteamLib`, without another round: the queue keeps one more entry free for the closing error,
so it isn't lost and mistaken for a dropped connection.
Each WebSocket message is still decoded up to 32 MiB, decompressed content included.

The CM login supplies the regional cell ID used for Steam's CDN list. Each depot
spreads its requests over all eligible HTTPS mirrors, measures their response
speed and prefers the fastest server with room. Each server takes up to eight
requests at once. Failed or corrupt responses are retried on another server;
repeatedly failing servers rest before being tried again. Slow requests for the
manifest or the oldest pending chunks can also race another mirror.

CDN authorization is requested and renewed separately for each server on 401/403.
Transient requests get up to five failed attempts with exponential backoff, and
the engine can reconnect to Steam up to three times. Verified partial content survives retries.
This improves recovery from individual inaccessible CDNs. It does not guarantee
connectivity where Steam authentication or the CM directory itself is blocked;
real network tests in China are still required.

## Credentials in memory

The password, Steam Guard codes, refresh and access tokens and the auth session's request ID are
wiped from memory with `zeroize` when they are dropped, and the structs and protobuf messages
that hold them print no credential through `Debug`. That covers the stdin line that carried
them (read into a buffer sized for the longest command, so it never reallocates), the decoded
commands, the encoded authentication requests and responses, the CM logon message, the token
handed to the host and the `Session/Authenticated` line written to stdout. Wiping is best effort
and can't reach copies made outside this code:

- the standard library's stdin and stdout buffers, and the OS pipes;
- serde_json's scratch buffer for a JSON string containing escape sequences;
- reqwest's request body and URL (the access token for `RevokeToken` travels in the query), the
  HTTP response chunks, and the WebSocket and TLS buffers the CM logon frame passes through;
- CDN tokens and depot keys, which are short-lived and not account credentials;
- the host process, which holds the password and token in JavaScript strings.

Memory isn't locked (no `mlock`), so the OS may swap a credential out before it is wiped. Drop
doesn't run on `std::process::exit` or an aborting panic: main exits that way when the host has
stopped reading, after revoking the session, and the stdin reader thread's current line is not
wiped then. The credential types implement neither `PartialEq` nor a printing `Debug`; the
protobuf messages derive `PartialEq` for tests. The only comparison of credentials is a new
Steam Guard code against the user's earlier ones, a local check with no remote observer, so its
timing doesn't matter.

## Files and limits

Chunks are decrypted, decompressed and checked with Steam's SHA-1 and Adler-32
checksums. The engine supports ZIP/DEFLATE, VZip/LZMA and VZstd/Zstandard. It uses
up to sixty-four concurrent chunk downloads across the CDN pool, up to thirty-two
prepared files and four verification readers. Completed chunks are written at
their offsets as they arrive, so a slow chunk holds up only its own file. Up to
sixteen decoded chunks wait for the writer, and response sizes are bounded: a chunk body by the
chunk's compressed size in the manifest, which must not be zero.

Progress tracks installed bytes across CDN retries. Existing files are inspected
first for resumption; the final verification phase starts after all files are
installed and reads the complete installation before reporting success. Steam's
zero SHA-1 sentinel is accepted only for empty files with no chunks.

Files are assembled in `.bs-download/<depot>/<manifest>`, verified and replaced
atomically. A per-destination file lock prevents concurrent writers. Cancelling
does not replace an installed file with its incomplete replacement. Missing or
corrupt official files are repaired; extra mod, map and configuration files are
not deleted. An official file modified by a mod is restored when verifying it,
as with a normal game repair.

Manifest v5 is supported. Symlink entries and unsafe paths are rejected. The
manifest signature section must be present, but its RSA signature is not verified;
the manifest pin below stands in for it. VZipDelta, LAN transfers,
private branches, disk-space reservation and sharing chunks between installations
are not implemented. Resume data belongs to each installation. A pending marker
identifies the depot and manifest until all files finish, so BSManager can resume
even if its library scan has already discovered the partial installation.

## Manifest pins

Pinned or nothing: the downloader only installs a (depot, manifest) listed in
`src/content/pin.rs`, which for now holds Beat Saber 1.44.1 (620981, 7621452421350879947).
Any other version is refused with `Error/UnpinnedManifest` right after the start command,
before signing in, and can be neither downloaded nor verified until its pin is added in a
reviewed change.

Every file's SHA-1 comes from the manifest, and its signature isn't checked, so without a pin a
CDN server (partner caches included) that answers the manifest request first could choose what
gets installed. A pin is a SHA-256 over the manifest's parsed, name-decrypted file list: each
entry's path (`\` as `/`), type, size, executable flag, whole-file SHA-1 and chunk list (each
chunk's SHA-1, Adler-32, offset and both sizes), sorted by path. The exact serialization is
documented in `pin.rs`. Steam's client keeps its own copy with
decrypted names and no signature, so pins are computed from that copy
(`steamapps/depotcache/<depot>_<manifest>.manifest` after Steam installed the version) by a test
that also checks every file against `sha1sum` of Steam's installation. Both files are committed
under `src/content/tests/steam-client`.

A CDN manifest must have encrypted names. Its pin is checked right after the names are decrypted,
before any chunk is requested or file written; a server whose manifest doesn't match counts as a
failed server, and the request moves on to another one. A cached manifest
(`.bs-download/manifests` inside the installation, which travels with imported folders) is checked
the same way when it is loaded and is fetched again if it doesn't match. It is written only once
an installation has passed its final verification, and removed when a file fails its hash
check. Before decoding, the
parser also caps the entries (16,384), chunks per file (8,192), chunks in all (262,144) and the
length of a stored name (4,096 bytes); 1.44.1 has 566 entries, at most 64 chunks per file, 2,098
chunks and names of at most 146 bytes.

## Tests

```sh
cargo test --locked --manifest-path externals/bs-downloader/Cargo.toml
pnpm exec jest --runInBand src/__tests__/unit/bs-downloader.test.ts
```

The Rust suite uses local HTTP fixtures for authentication, encrypted manifests,
all chunk formats, corrupt data, cache reuse, repair, concurrency and cancellation.
Opt-in `live_` tests contact Steam without account credentials. The pin test reads Steam's
own 1.44.1 manifest from `src/content/tests/steam-client`. A real authenticated
Beat Saber download, distribution packaging and China connectivity must also be
checked before release.

## Source references

The authentication, wire formats, content engine and selected filesystem helpers
were adapted from [Zagrios/forge at 692fb562](https://github.com/Zagrios/forge/tree/692fb562d5fd604a919e787ad0db5101d6b751a8),
with a reduced CM client and BSManager-specific protocol, orchestration and build.
There is no build or runtime dependency on Forge. Keep fixes in these shared-origin
parts easy to compare with the original project.

The parallel CDN scheduler and unordered chunk writer were adapted from
[Zagrios/sailover at 04efbffb](https://github.com/Zagrios/sailover/commit/04efbffba47c889774f98fbd578e6223e1706ca6),
keeping BSManager's pending-install marker, final verification and host protocol.

Protocol references used by Forge include [SteamKit](https://github.com/SteamRE/SteamKit)
and [DepotDownloader](https://github.com/SteamRE/DepotDownloader). No C# assemblies
or executables from those projects are included.
