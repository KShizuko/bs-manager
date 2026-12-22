# Releasing (for the maintainer)

[release.yml](../.github/workflows/release.yml) builds and publishes releases; nobody builds them by
hand. A version is upstream's version plus this fork's revision, and is written in two ways, because
Electron needs a three-part version:

| Where | First release | Next one | After syncing upstream 1.6.1 |
|---|---|---|---|
| CHANGELOG heading, tag (`v…`), file name | `1.6.0.1` | `1.6.0.2` | `1.6.1.1` |
| `version` in `package.json` and `release/app/package.json`, shown in the app | `1.6.0+1` | `1.6.0+2` | `1.6.1+1` |

## Steps

1. On `hardening`, update `assets/jsons/bs-versions.json` from
   [Zagrios/bs-manager](https://github.com/Zagrios/bs-manager/blob/master/assets/jsons/bs-versions.json).
   Installed game versions that aren't in it aren't shown.
2. Still on `hardening`, set the version in both `package.json` files and turn the first CHANGELOG
   heading, `## Not released yet ~`, into
   `## [1.6.0.1](https://github.com/KShizuko/bs-manager/releases/tag/v1.6.0.1) (Dec 31, 2026)`.
   Delete the two "PR Merged since…" lines below it: the rest of the section becomes the release notes.
3. Push `hardening`. The `release` run is a dry run: its summary must say `master would release v1.6.0.1`
   and show the files and notes, and there must be no warning about the version or the environment.
4. Fast-forward `master` to `hardening` (no merge commit, squash or rebase), so that `master` releases
   the commit the dry run built.
5. Approve the `publish` job in the Actions tab, within 30 days: the attested files are kept that long.
6. The next change on `hardening` puts `## Not released yet ~` back above the released version.

A push to `master` whose first CHANGELOG heading is `Not released yet` or an already tagged version
releases nothing.

If a job fails for an outside reason (network, runner), re-run the failed jobs. If you reject a run, or
it needs a fix after the `attest` job has passed, release the fix as the next revision: files of the
rejected version are attested already. Never replace a file of a published release, since it would no
longer match its attestation.

## One-time repository settings

- Environment `release`: the maintainer as required reviewer, and deployment branches limited to
  `master`. Leave "Prevent self-review" off: whoever pushes also approves. The workflow refuses to
  release without these.
- Branch ruleset for `master`: no force pushes, no deletion. Don't require pull requests; that would
  block the fast-forward.
- Tag ruleset for `v*`: no updates, no deletion. Creation must stay allowed, because the `publish` job
  creates the tag.
