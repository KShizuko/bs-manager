# bs-manager (supply-chain-hardened fork)

BSManager (Electron + React, TypeScript), forked for the Steam Frame (ARM64 Linux). It downloads
Beat Saber versions from Steam with the user's Steam login, so it handles credentials, and it
installs mods and the native ARM64 build (bs-arm64). This fork hardens it. The goal is
releases built from source in CI with build-provenance attestations. So far there is a build-only
CI (`.github/workflows/ci.yml`); the release workflow is still to come. It is a permanent fork and
is never upstreamed.

## Layout

- `src/main/`: the Electron main process (services, IPC handlers in `ipcs/`, `preload.ts`)
- `src/renderer/`: the React UI; `src/shared/`: types and IPC routes shared by both
- `externals/bs-downloader/`: the Rust Steam depot downloader (login, manifests, chunks)
- `release/app/`: the packaged app's own `package.json` (native modules) and lockfile
- `electron-builder.config.js`, `electron.vite.config.mts`, `.erb/scripts/`: build and packaging
- `src/main/services/bs-arm64.service.ts`: the ARM64 tab (installs the bundled bs-arm64 release into
  an instance); `src/shared/models/bs-arm64/bs-arm64-release.json` pins that release
- `src/shared/frame-features.ts`: the central list of features the Frame build switches off (maps,
  playlists, models, OneClick links, the in-app updater); only their entry points read it, their
  code stays as upstream's

## Trust model (don't weaken)

The inherited code doesn't meet all of this yet. Open audit findings include:
- OneClick links (`bsplaylist://` fetches any URL once confirmed): dormant while switched off in
  `src/shared/frame-features.ts`; fix before re-enabling;
- the map search cache (`song_details_cache_v1.gz`), fetched from Zagrios' beat-saber-scraped-maps
  master: dormant while switched off in `src/shared/frame-features.ts`; fix before re-enabling.

New code must meet the model, and every change moves existing code towards it.

- npm packages: only through the two lockfiles (registry tarballs with sha512 integrity), installed
  with `--frozen-lockfile`. No dependency's install script runs; the root `pnpm-workspace.yaml`
  (`allowBuilds`) says for each why it isn't needed, and one that isn't listed there fails the
  install (`strictDepBuilds`). Allow one only with a stated reason. Only the two projects' own
  `preinstall`/`postinstall` scripts run (package.json, release/app/package.json). Rust crates: only
  through `Cargo.lock` (`--locked`).
- The app's own components and tools are bundled or pinned by SHA-256 in this repository, never
  taken from a remote "latest". That covers bs-arm64, bs-downloader, helper scripts and the
  version list.
- Content the user chooses (mods, maps, playlists, models) comes from remote services and can't
  be pinned here. It is checked against the source's per-file hashes, with every path tied to a
  hash and confined to the instance; extra files are refused.
- Steam credentials:
  - The password and the refresh token reach bs-downloader only as JSON on stdin: never as an
    argument, an environment variable, a log line or a file.
  - The token comes back over stdout and stays in the main process. It is stored only through
    `safeStorage`, never as plain text (`basic_text` is refused).
  - Neither ever goes to the renderer or a log.
- CI: workflows keep `permissions: {}`. Actions are pinned by full commit SHA. A job that needs a
  permission declares only that one, with the reason in a comment. Node and Rust are the exact,
  checked versions in `.github/toolchains.env`, never the runner image's.

## Security rules for app code

- Linux processes start with `spawn`/`execFile` and argument arrays; no `shell: true`, no
  `bash -c` with interpolated paths or names.
- Paths from the renderer, deep links, imported instances or remote JSON are confined: realpath
  under the managed root, no `..`, no absolute paths.
- Deep links and other external input never choose a command, an executable, environment values
  or a path. A launch they start needs a main-process confirmation.
- IPC: the preload exposes only allow-listed channels; handlers check the sender and validate
  every argument. `shell.openExternal` gets https URLs only.
- Remote text is rendered as React text, never as HTML.

## Steam traffic (Steam accounts are at stake)

bs-downloader talks to Steam with the user's own login, so nothing may look like abuse or risk
rate limiting or a lockout:
- Begin-session, Steam Guard submits and RevokeToken (4 s timeout) run once each. The only automatic
  repeats are bounded: the CM logon runs at most 3 times per download, 2 s and 4 s apart, and only
  after connection errors; polling waits Steam's own interval (at least 1 s), tolerates 3
  transient failures and ends after 5 minutes.
- A rejected credential ends the login. A rejected Steam Guard code asks the user for a new one:
  one submit per typed code, at most 3 codes per login.
- Throttling from authentication or the CM (EResult 84 RateLimitExceeded, 87
  AccountLoginDeniedThrottle) ends the run without a retry and is never treated as a connection
  error.
- Keep the existing bounds (CM rounds; CDN requests per server, races, attempts and backoff; at most
  3 CDN tokens per server, requested one at a time) unless a reviewed ticket changes them for a
  stated reason. Add no new Steam endpoints without one.

## Commands

- CI (`ci.yml`, on every branch push) is the test; don't rely on a local Node or Rust toolchain.
  Actions stays off until every branch and tag carries only reviewed workflows
  (`.claude/rules/workflows.md`). Until a CI run has passed, say so instead of claiming a pass.
- CI runs, in order: `.github/scripts/fetch-bs-arm64.sh`; `pnpm install --frozen-lockfile`;
  `cargo test --locked --manifest-path externals/bs-downloader/Cargo.toml`;
  `pnpm run build-rust-scripts`; `pnpm run lint`; `pnpm run build`; `pnpm run test:unit`; and
  electron-builder for the arm64 AppImage.
- Crate updates, including new crates once they are in Cargo.toml: list `<crate> <exact version>`
  lines in `.github/cargo-update.txt`. A push that changes it runs `cargo-update.yml`, which uploads
  the re-resolved Cargo.lock and a list of the changed packages. Check every changed crate against
  its source before committing the lockfile, and empty the request list in that same commit.
- bs-arm64 updates: CI warns when KShizuko/bs-arm64 has a newer release than the one bundled. Moving
  to it is a reviewed ticket: download the release, check it (`gh attestation verify` with the flags
  in `.github/scripts/fetch-bs-arm64.sh`), then set the tag, every SHA-256 and the version lists in
  `bs-arm64-release.json`. CI compares them with the release's manifest. Check that
  `hasX64ModLoader` still looks at exactly the BSIPA files the installer replaces
  (`_install_bsipa_fix`): the tests can't notice when it doesn't.

## Conventions

- Commits: title only, `BS-XXXX <imperative title>` (space, no colon, at most 70 characters), one
  task per commit, no body or trailer. The one exception is the `(cherry picked from commit <sha>)`
  line that `git cherry-pick -x` adds for upstream fixes. The key counter is shared with the
  bs-arm64 fork.
- Before each commit, have a fresh reviewer agent review the staged diff adversarially; fix
  blockers and should-fixes first.
- Never write to GitHub (pushes, tags, workflow runs and re-runs, releases, PRs, issues, comments,
  repository settings): the maintainer does that. `.claude/settings.json` and
  `.claude/hooks/guard-remote-writes.sh` enforce it as a guardrail. Read-only `gh` (view, list, logs,
  `api` GET) is fine.
- Never push tags, and never push a branch or tag that still contains the inherited workflows. A
  tag fetched from upstream (e.g. `v1.6.0-frame.10`) points at commits whose old workflows would
  publish with a write token.
- Comments say why (intent, constraint, threat), not what the next line does. Describe upstream
  neutrally: this fork adds defence in depth; it doesn't imply anything about upstream's authors.

## Upstream

`upstream` is DaVarga/bs-manager (the Steam Frame fork; push disabled), which is based on
Zagrios/bs-manager. Bring fixes in one reviewed ticket at a time, never by merging upstream
wholesale; it would bring back removed workflows and unpinned downloads.
