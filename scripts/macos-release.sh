#!/bin/sh
# Build and check a release's macOS archive (darwin-arm64) on your own Mac, the same steps as the
# `macos-release` job in .github/workflows/ci.yaml, for when that job cannot run.
#   sh scripts/macos-release.sh v0.19.0
# It clones the tag into a new temporary folder (your checkout is not touched), packs, verifies
# on the Node release pins, and runs the macOS tests. It needs git access to the repository and
# the pinned Node: MyPi's own (in ~/.local/opt/mypi/runtime) is one, or set MYPI_NODE.
set -eu
tag=${1:-}
case "$tag" in v[0-9]*.[0-9]*.[0-9]*) ;; *) echo "Usage: sh scripts/macos-release.sh vX.Y.Z" >&2; exit 1 ;; esac
[ "$(uname -s) $(uname -m)" = "Darwin arm64" ] || {
  echo "Run this on a Mac with Apple silicon (in a terminal that is not under Rosetta)." >&2
  exit 1
}
node=${MYPI_NODE:-"$HOME/.local/opt/mypi/runtime/bin/node"}
[ -x "$node" ] || node=$(command -v node || true)
[ -n "$node" ] && [ -x "$node" ] || { echo "No Node found: install MyPi first, or set MYPI_NODE." >&2; exit 1; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/mypi-release.XXXXXX")
echo "Building $tag in $dir"
git clone --quiet --depth 1 --branch "$tag" https://github.com/Maitreyapatel/MyPi.git "$dir/MyPi"
cd "$dir/MyPi"
pin=$(sed -n 's/^node_version=//p' scripts/install.sh)
have=$("$node" -p process.versions.node)
[ "$have" = "$pin" ] || {
  echo "$tag pins Node $pin; $node is $have. Install MyPi $tag first (it brings Node $pin), or set MYPI_NODE." >&2
  exit 1
}
# No ._ files in the archive; no Keychain, desktop alerts or real cloud in the tests.
export PATH="$(dirname "$node"):$PATH" COPYFILE_DISABLE=1 MYPI_TEAM_KEYRING=off MYPI_DESKTOP_ALERTS=off MYPI_CLOUD_URL=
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
