#!/usr/bin/env bash
# Puts the bs-arm64 release files this build bundles into assets/bs-arm64, for electron-builder.
#
# bs-arm64-release.json decides what is bundled: the files must match its SHA-256 pins, which were set
# from a release checked by hand. The attestation is checked as well, so a pin can only ever name files
# that our own bs-arm64 release workflow built from its master branch.
#
# Needs GH_TOKEN, because gh doesn't start without one. The data is public: a token without any
# permission is enough.
set -euo pipefail
cd "$(dirname "$0")/../.."

repo=KShizuko/bs-arm64
pins=src/shared/models/bs-arm64/bs-arm64-release.json
out=assets/bs-arm64

fail() { echo "::error::$1"; exit 1; }

# The tag and the names become parts of a URL and of paths.
tag=$(jq -er .tag "$pins")
[[ $tag =~ ^v[0-9]+(\.[0-9]+){3}$ ]] || fail "unexpected bs-arm64 tag in $pins: $tag"
files=$(jq -er '.artifacts | to_entries[] | "\(.value) \(.key)"' "$pins")
manifest_sha=$(jq -er .manifestSha256 "$pins")

# fetch <sha256> <name> <folder>
fetch() {
  local sha=$1 name=$2 dir=$3 try
  [[ $sha =~ ^[0-9a-f]{64}$ && $name =~ ^bs-arm64-[A-Za-z0-9.-]+$ ]] || fail "unexpected pin: $sha $name"
  curl -fsSL --proto '=https' --retry 3 -o "$dir/$name" \
    "https://github.com/$repo/releases/download/$tag/$name"
  echo "$sha  $dir/$name" | sha256sum -c - || fail "$name doesn't match its pinned SHA-256"
  for try in 1 2 3; do
    if gh attestation verify "$dir/$name" --repo "$repo" \
        --signer-workflow "$repo/.github/workflows/release.yml" \
        --source-ref refs/heads/master --deny-self-hosted-runners; then
      echo "$name: attestation OK"
      return
    fi
    # The attestation service can be briefly unreachable; a wrong attestation fails all three times.
    [ "$try" = 3 ] || sleep 5
  done
  fail "$name has no valid attestation by $repo's release workflow"
}

rm -rf "$out"
mkdir -p "$out"
# The list is on its own descriptor, so nothing that fetch runs can swallow the rest of it.
while read -r sha name <&3; do
  fetch "$sha" "$name" "$out"
done 3<<<"$files"

# What the app offers must be what the release was tested with, so the pins can't drift from the
# release's own manifest when they are bumped by hand.
work=$(mktemp -d)
fetch "$manifest_sha" bs-arm64-manifest.json "$work"
jq -S '{tag: .version, protonVersions: (.protonVersions | map_values(.artifact)), bsVersions, bsipaVersions}' \
  "$work/bs-arm64-manifest.json" > "$work/release"
jq -S '{tag, protonVersions, bsVersions, bsipaVersions}' "$pins" > "$work/pinned"
diff "$work/release" "$work/pinned" || fail "$pins doesn't say the same as $tag's manifest"

# Only a reminder: moving to a newer release is a reviewed change of the pins, never automatic.
latest=$(gh api "repos/$repo/releases/latest" --jq .tag_name) || latest=
if [ -z "$latest" ]; then
  echo "::warning::couldn't look up the newest $repo release"
elif [ "$latest" != "$tag" ]; then
  echo "::warning::$repo has released $latest; this build bundles $tag"
fi
