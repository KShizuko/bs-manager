# bs-manager (Steam Frame fork)

BSManager (Electron + React, TypeScript), forked for the Steam Frame (ARM64 Linux). It downloads
Beat Saber versions from Steam with the user's Steam login, so it handles credentials, and it
installs mods and the native ARM64 build (bs-arm64). The app behaves as upstream's; what this fork
adds is a controlled supply chain: releases are built from source in CI with build-provenance
attestations (`.github/workflows/release.yml`, which builds through `ci.yml`; steps in
`docs/releasing.md`). It is a permanent fork and is never upstreamed.

## Layout

- `src/main/`: the Electron main process (services, IPC handlers in `ipcs/`, `preload.ts`)
- `src/renderer/`: the React UI; `src/shared/`: types and IPC routes shared by both
- `externals/bs-downloader/`: the Rust Steam depot downloader (login, manifests, chunks)
- `release/app/`: the packaged app's own `package.json` (native modules) and lockfile
- `electron-builder.config.js`, `electron.vite.config.mts`, `.erb/scripts/`: build and packaging
- `src/main/services/bs-arm64.service.ts`: the ARM64 tab (installs bs-arm64 into an instance)
- `src/shared/features.ts`: the features this build leaves out

## Approach

- Upstream's code is audited and trusted. Keep its behaviour and keep the diff to it small: no
  hardening, refactoring or rebuilding of the app's internals.
- Don't break normal use. If reading the code can't show that a change is safe for something people
  use, don't make it; report it instead.
- Features the Frame build doesn't use (maps, playlists, models, OneClick links, the updater) are
  switched off in `src/shared/features.ts`. Their code stays in place; only the places that show or
  start them read the flags.
- The system doesn't open `bsmanager://` links with BSManager on Linux. The shortcuts BSManager
  creates pass such a link as an argument, so handling that argument has to stay.

## External code (don't weaken)

- npm packages: only through the two lockfiles (registry tarballs with sha512 integrity), installed
  with `--frozen-lockfile`. No dependency's install script runs; the root `pnpm-workspace.yaml`
  (`allowBuilds`) says for each why it isn't needed, and one that isn't listed there fails the
  install (`strictDepBuilds`). Allow one only with a stated reason. Only the two projects' own
  `preinstall`/`postinstall` scripts run (package.json, release/app/package.json). Rust crates: only
  through `Cargo.lock` (`--locked`).
- The app's own components and tools are bundled or pinned by SHA-256 in this repository, never
  taken from a remote "latest". That covers bs-arm64, bs-downloader, the version list and the
  supporters list. Before a release, update `bs-versions.json` from Zagrios/bs-manager: installed
  versions that aren't in it aren't shown. No executables are committed; CI builds bs-downloader.
- Content the user chooses (game versions, mods) comes from its usual services, as in upstream.
- CI: workflows keep `permissions: {}`. Actions are pinned by full commit SHA. A job that needs a
  permission declares only that one, with the reason in a comment. Only release.yml has
  any: its publish job can write to the repository, runs none of its code, and waits for the
  maintainer's approval in the `release` environment. Node and Rust are the exact, checked versions in
  `.github/toolchains.env`, never the runner image's.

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
  `src/shared/models/bs-arm64/bs-arm64-release.json`. CI compares them with the release's manifest.
  The new `bs-arm64.sh` also launches instances that releases since v0.5.0 patched: if the installer's
  `launch.py` or `prefix.py` changed, check that this still works, or make `isReady` in
  `bs-arm64.service.ts` ask for a reinstall.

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
  neutrally: nothing here implies anything about upstream's authors.

## Upstream

`upstream` is DaVarga/bs-manager (the Steam Frame fork; push disabled), which is based on
Zagrios/bs-manager. Bring fixes in one reviewed ticket at a time, never by merging upstream
wholesale; it would bring back removed workflows and unpinned downloads.
