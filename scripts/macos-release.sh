#!/bin/sh
# Build and check a release's macOS archive (darwin-arm64) on your own Mac, the same steps as the
# `macos-release` job in .github/workflows/ci.yaml, for when that job cannot run.
#   sh scripts/macos-release.sh v0.19.0        a release tag
#   sh scripts/macos-release.sh my-branch      a trial build of a pushed branch, to test on a Mac
#                                              (its archive name has the commit; never published)
# It clones the tag into a new temporary folder (your checkout is not touched), fetches the Node
# that release pins from nodejs.org (checked against its pinned checksum) unless MYPI_NODE names
# that version, packs, verifies, and runs the macOS tests. It needs git access to the repository.
set -eu
tag=${1:-}
[ -n "$tag" ] || { echo "Usage: sh scripts/macos-release.sh vX.Y.Z (or a branch, for a trial)" >&2; exit 1; }
[ "$(uname -s) $(uname -m)" = "Darwin arm64" ] || {
  echo "Run this on a Mac with Apple silicon (in a terminal that is not under Rosetta)." >&2
  exit 1
}
dir=$(mktemp -d "${TMPDIR:-/tmp}/mypi-release.XXXXXX")
echo "Building $tag in $dir"
git clone --quiet --depth 1 --branch "$tag" https://github.com/Maitreyapatel/MyPi.git "$dir/MyPi"
cd "$dir/MyPi"
pin=$(sed -n 's/^node_version=//p' scripts/install.sh)
node=${MYPI_NODE:-}
if [ -z "$node" ] || [ "$("$node" -p process.versions.node 2>/dev/null)" != "$pin" ]; then
  # The Node this release pins, as its install.sh would fetch it.
  want=$(sed -n 's/^node_sha256_darwin_arm64=//p' scripts/install.sh)
  file="node-v$pin-darwin-arm64.tar.xz"
  echo "Fetching Node $pin from nodejs.org"
  curl --fail --location --silent --show-error --proto '=https' --tlsv1.2 \
    --output "$dir/$file" "https://nodejs.org/dist/v$pin/$file"
  [ "$(shasum -a 256 "$dir/$file" | cut -d' ' -f1)" = "$want" ] ||
    { echo "The Node download does not match the checksum $tag pins." >&2; exit 1; }
  mkdir "$dir/node"
  tar -xf "$dir/$file" -C "$dir/node" --strip-components=1
  node="$dir/node/bin/node"
fi
# No ._ files in the archive; no Keychain, desktop alerts or real cloud in the tests; pnpm comes
# through corepack (it ships with Node) without asking.
export PATH="$(dirname "$node"):$PATH" COPYFILE_DISABLE=1 MYPI_TEAM_KEYRING=off MYPI_DESKTOP_ALERTS=off MYPI_CLOUD_URL= COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack pnpm install --frozen-lockfile
corepack pnpm release:pack
archive=$(ls .local/releases/mypi-*-darwin-arm64.tar.gz)
corepack pnpm release:verify --archive "$archive" --strict-node
corepack pnpm typecheck
corepack pnpm vitest run tests/app tests/remote tests/research tests/sessions tests/protocol \
  tests/team/credentials.test.ts tests/e2e/upgrade.test.ts tests/e2e/daemon-handover.test.ts \
  tests/e2e/home.test.ts
corepack pnpm test:repo
echo
echo "Done. Send this folder to whoever publishes the release (it holds no secrets):"
echo "  $dir/MyPi/.local/releases"
cat .local/releases/*.sha256
