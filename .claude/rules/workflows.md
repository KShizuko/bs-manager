---
paths:
  - ".github/**"
---

# GitHub Actions workflows

- Top-level `permissions: {}`. A job that truly needs a permission declares only that one, and
  the reason goes in a comment.
- Check out with plain git (`git init`, `fetch --depth 1 origin "$GITHUB_SHA"`), not a third-party
  action, so no token is stored in the checkout. Any action that is used is pinned by full commit
  SHA, with its version in a comment; never a branch (`@stable`) or a major tag (`@v4`).
- No caches (`actions/cache`, setup-node `cache:`): a poisoned cache would outlive the run that
  wrote it.
- Toolchains are pinned exactly and checked: Node against nodejs.org's GPG-signed SHASUMS, Rust
  through a pinned toolchain. pnpm runs only through Corepack (`corepack enable pnpm`, an empty
  `COREPACK_HOME`), because Corepack is the only path that checks the `+sha512` pin in
  `packageManager`. No pnpm from mise or `pnpm/action-setup` on PATH. Both package.json files must
  carry the same pin.
- Pass values between jobs through `env:`, never by splicing `${{ }}` into a script.
- No secrets. release.yml is the only workflow with write permissions (attestations, and the release
  itself after approval). Don't add another workflow or job that publishes, pushes or holds a write
  token without the maintainer's explicit decision.
- Actions stays disabled on the repository until every branch and tag on GitHub carries only
  reviewed workflows. GitHub runs the workflows of the ref an event fires on, so pushing any ref
  that still contains the inherited ones (an old tag, upstream's branches) would run them.
