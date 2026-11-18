#!/bin/sh
# Install MyPi from a release archive as `mypi`.
#   sh install.sh mypi-0.16.0-linux-x64.tar.gz      (its .sha256 file must be next to it)
# It never removes or overwrites a release that a running program uses, so running sessions,
# background services and research runs keep working through an update.
# An archive is built for one platform, named at the end of its file name: linux-x64, or
# darwin-arm64 and darwin-x64 for macOS (experimental). scripts/release-platform.mjs has the list.
set -eu
command_name=mypi
archive=""
for arg in "$@"; do
  case "$arg" in
    --side-by-side)
      echo "--side-by-side was removed in MyPi 0.16: it shared your memory and background service with mypi." >&2
      echo "To try a build from source, use pnpm release:next (it installs into a home of its own)." >&2
      exit 1
      ;;
    -h | --help)
      echo "Usage: sh install.sh ARCHIVE"
      echo "Installs MyPi as ~/.local/bin/mypi."
      exit 0
      ;;
    *) archive=$arg ;;
  esac
done
[ -n "$archive" ] || { echo "Usage: sh install.sh ARCHIVE" >&2; exit 1; }
case "$(uname -s) $(uname -m)" in
  "Linux x86_64") platform=linux-x64 ;;
  "Darwin arm64") platform=darwin-arm64 ;;
  "Darwin x86_64") platform=darwin-x64 ;;
  *)
    echo "MyPi releases are for Linux x86_64 and, as an experiment, macOS." >&2
    exit 1
    ;;
esac
[ -f "$archive" ] || { echo "No file $archive." >&2; exit 1; }
[ -f "$archive.sha256" ] || { echo "Missing $archive.sha256; download it from the same release." >&2; exit 1; }
# The native modules inside an archive only run on the platform it was built on.
name=$(basename "$archive" .tar.gz)
for other in linux-x64 darwin-arm64 darwin-x64; do
  [ "$other" = "$platform" ] && continue
  case "$name" in
    *-"$other")
      echo "$archive was built for $other; this computer needs a $platform archive." >&2
      exit 1
      ;;
  esac
done
expected=$(cut -d' ' -f1 "$archive.sha256")
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$archive" | cut -d' ' -f1)
elif command -v shasum >/dev/null 2>&1; then
  # macOS has shasum instead; it prints the same "hash  file" line.
  actual=$(shasum -a 256 "$archive" | cut -d' ' -f1)
else
  echo "Cannot check the download: neither sha256sum nor shasum was found." >&2
  exit 1
fi
[ "$expected" = "$actual" ] || { echo "Checksum mismatch for $archive; download it again." >&2; exit 1; }

# Node 24.22 or newer: MYPI_NODE, a Node kept in ~/.local/opt/mypi/runtime, PATH, nvm or fnm.
node_ok() {
  "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 24 || (a === 24 && b >= 22) ? 0 : 1)' 2>/dev/null
}
node_dir=""
for candidate in "${MYPI_NODE:-}" "$HOME/.local/opt/mypi/runtime/bin/node" "$(command -v node 2>/dev/null || true)" \
  "$HOME"/.nvm/versions/node/v2[4-9]*/bin/node "$HOME"/.local/share/fnm/node-versions/v2[4-9]*/installation/bin/node; do
  if [ -n "$candidate" ] && [ -x "$candidate" ] && node_ok "$candidate"; then
    node_dir=$(dirname "$candidate")
    break
  fi
done
if [ -z "$node_dir" ]; then
  echo "MyPi needs Node 24.22 or newer (found: $(node --version 2>/dev/null || echo none))." >&2
  echo "Install it with nvm (nvm install 24) or from https://nodejs.org, then run this again." >&2
  echo "Or point to one: MYPI_NODE=/path/to/node sh install.sh $archive" >&2
  exit 1
fi
[ -x "$node_dir/npm" ] || command -v npm >/dev/null 2>&1 ||
  echo "Note: npm was not found. Pi packages from npm need it (Node from nodejs.org includes it)."

opt="$HOME/.local/opt/mypi"
bin_dir="$HOME/.local/bin"
bin="$bin_dir/$command_name"
mkdir -p "$opt" "$bin_dir"
# What running programs use, read once. Without `ps`, nothing is removed or replaced.
if running=$(ps -A -o args= 2>/dev/null); then ps_ok=1; else ps_ok=0; running=""; fi
in_use() { [ "$ps_ok" = 1 ] || return 0; printf '%s\n' "$running" | grep -qF "$1/"; }
# The same archive again keeps its folder. Another archive with the same name (a rebuild) goes to
# a folder of its own: a running program never sees its files change under it.
target="$opt/$name"
reuse=0
if [ -d "$target" ]; then
  if [ "$(cat "$target/.archive-sha256" 2>/dev/null)" = "$actual" ]; then
    reuse=1
  else
    target="$opt/$name-$(printf '%s' "$actual" | cut -c1-8)"
    [ "$(cat "$target/.archive-sha256" 2>/dev/null)" = "$actual" ] && reuse=1
  fi
fi
if [ "$reuse" = 1 ]; then
  echo "$(basename "$target") is already unpacked; keeping it."
else
  [ -d "$target" ] && in_use "$target" && { echo "$target is in use; not replacing it." >&2; exit 1; }
  rm -rf "$target.tmp"
  mkdir -p "$target.tmp"
  tar -xzf "$archive" -C "$target.tmp"
  rm -rf "$target"
  mv "$target.tmp/mypi" "$target"
  rmdir "$target.tmp"
  printf '%s\n' "$actual" >"$target/.archive-sha256"
fi
name=$(basename "$target")

{
  echo '#!/bin/sh'
  echo "# MyPi launcher (install.sh): $name"
  echo "export PATH=\"$node_dir:\$PATH\""
  echo "exec \"$target/bin/mypi\" \"\$@\""
} >"$bin.tmp"
chmod 755 "$bin.tmp"
mv -f "$bin.tmp" "$bin"
echo "Installed $name as $bin."

# Keep the three newest releases, every release a launcher still runs, and every release a running
# program uses (a session, a background service, a research run); older ones only take space.
# Only this platform's releases count: a home folder shared between computers may hold others.
if [ "$ps_ok" = 1 ]; then
  ls -1dt "$opt"/mypi-*-"$platform" "$opt"/mypi-*-"$platform"-* 2>/dev/null | tail -n +4 | while IFS= read -r old; do
    [ "$old" = "$target" ] && continue
    case "$old" in *.tmp) continue ;; esac
    grep -qsF "$old/" "$bin_dir"/mypi* && continue
    in_use "$old" && continue
    rm -rf "$old"
    echo "Removed an older MyPi release: $(basename "$old")."
  done
else
  echo "Kept the older MyPi releases: ps could not list the running programs."
fi
# The shell's startup file: bash on Linux, zsh on macOS.
case "$platform" in
  darwin-*) rc="~/.zshrc" ;;
  *) rc="~/.bashrc" ;;
esac
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "Add $bin_dir to your PATH, for example: echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> $rc" ;;
esac
case "$platform" in
  darwin-*) echo "Note: MyPi on macOS is experimental. Research runs there without a sandbox." ;;
esac
# The first steps, as in Get started (docs/user/get-started.md and packages/shared/src/quickstart.ts):
# each line can be copied as it is (a shell skips what follows #).
cat <<EOF

Next steps (copy a line, or run $command_name doctor to check the install):
  $command_name                                          # start a session in a project folder, then type /login
  $command_name remember "We deploy on Tuesdays"         # learn something, then: $command_name recall "deploy"
  $command_name login                                    # MyPi Cloud: your notes everywhere, teams and invites
  $command_name connect                                  # Claude Code and Codex
  $command_name research setup "make the tests faster"   # a research run, in a project folder
Guide: https://cloud.orqira.dev/docs/get-started
EOF
