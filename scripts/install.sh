#!/bin/sh
# Install MyPi from a release archive as `mypi`.
#   sh install.sh mypi-0.19.0-linux-x64.tar.gz      (its .sha256 file must be next to it)
# It never removes or overwrites a release that a running program uses, so running sessions,
# background services and research runs keep working through an update.
# An archive is built for one platform, named at the end of its file name: linux-x64, or
# darwin-arm64 for Macs with Apple silicon. scripts/release-platform.mjs has the list.
# Without a suitable Node, it installs MyPi's own: the official build from nodejs.org, checked
# against the checksum below, in ~/.local/opt/mypi/runtime. Nothing else on the computer changes.
set -eu
command_name=mypi
# MyPi's own Node. Change the three lines together (scripts/release.mjs and CI read them);
# https://nodejs.org/dist/vVERSION/SHASUMS256.txt has the checksums.
node_version=24.22.3
node_sha256_linux_x64=061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2
node_sha256_darwin_arm64=1d64136c8a43d648d1b3bad10797a4c995b1ca032d2bde8799de43b37f058fe5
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
      echo "Installs MyPi as ~/.local/bin/mypi. MYPI_NODE picks the Node to use (own: MyPi's own)."
      exit 0
      ;;
    *) archive=$arg ;;
  esac
done
die() {
  echo "$*" >&2
  exit 1
}
[ -n "$archive" ] || die "Usage: sh install.sh ARCHIVE"
system=$(uname -s)
cpu=$(uname -m)
case "$system $cpu" in
  "Linux x86_64") platform=linux-x64 ;;
  "Darwin arm64") platform=darwin-arm64 ;;
  "Darwin x86_64")
    # A shell under Rosetta says x86_64 on Apple silicon too.
    if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
      platform=darwin-arm64
    else
      die "MyPi needs a Mac with Apple silicon (M1 or newer). Intel Macs are not supported yet."
    fi
    ;;
  *) die "MyPi releases are for Linux x86_64 and Macs with Apple silicon; this computer is $system $cpu." ;;
esac
if [ "$system" = Darwin ]; then
  # Node 24 needs macOS 13.5 or newer.
  macos=$(sw_vers -productVersion 2>/dev/null || echo 0)
  awk -v v="$macos" 'BEGIN { split(v, p, "."); exit !(p[1] + 0 > 13 || (p[1] + 0 == 13 && p[2] + 0 >= 5)) }' ||
    die "MyPi needs macOS 13.5 or newer; this Mac has macOS $macos."
fi
[ -f "$archive" ] || die "No file $archive."
[ -f "$archive.sha256" ] || die "Missing $archive.sha256; download it from the same release."
# The native modules inside an archive only run on the platform it was built on.
name=$(basename "$archive" .tar.gz)
for other in linux-x64 darwin-arm64 darwin-x64; do
  [ "$other" = "$platform" ] && continue
  case "$name" in
    *-"$other") die "$archive was built for $other; this computer needs a $platform archive." ;;
  esac
done
# sha256 of a file: sha256sum on Linux, shasum on macOS (both print "hash  file").
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    die "Cannot check the download: neither sha256sum nor shasum was found."
  fi
}
expected=$(cut -d' ' -f1 "$archive.sha256")
actual=$(sha256 "$archive")
[ "$expected" = "$actual" ] || die "Checksum mismatch for $archive; download it again."

opt="$HOME/.local/opt/mypi"
runtime="$opt/runtime"
mkdir -p "$opt"
skipped=""
# "VERSION PLATFORM REAL-PATH" of a Node, or nothing when it does not run.
node_info() {
  "$1" -p 'process.versions.node + " " + process.platform + "-" + process.arch + " " + process.execPath' 2>/dev/null || true
}
# Whether a Node suits MyPi, and sets $use to the folder to run it from. "strict" (a Node found
# here): Node 24 at 24.22 or newer, built for this computer; others are noted in $skipped. "any"
# (MYPI_NODE names it on purpose): 24.22 or newer.
suits() { # node strict|any
  info=$(node_info "$1")
  if [ -z "$info" ]; then
    skipped="$skipped
  $1: does not run"
    return 1
  fi
  version=${info%% *}
  rest=${info#* }
  kind=${rest%% *}
  real=${rest#* }
  major=${version%%.*}
  minor=${version#*.}
  minor=${minor%%.*}
  if [ "$major" -lt 24 ] || { [ "$major" -eq 24 ] && [ "$minor" -lt 22 ]; } ||
    { [ "$2" = strict ] && [ "$major" -ne 24 ]; }; then
    skipped="$skipped
  $1: Node $version (MyPi needs Node 24, at 24.22 or newer)"
    return 1
  fi
  if [ "$kind" != "$platform" ]; then
    if [ "$2" = strict ]; then
      skipped="$skipped
  $1: built for $kind (under Rosetta?); this computer needs $platform"
      return 1
    fi
    echo "Note: $1 is built for $kind; this computer is $platform." >&2
  fi
  use=$(dirname "$real")
  # Homebrew's versioned folder goes away with `brew upgrade`; its opt link stays.
  case "$use" in
    */Cellar/*/*/bin)
      brew=${use%/Cellar/*}
      formula=${use#"$brew"/Cellar/}
      formula=${formula%%/*}
      [ -x "$brew/opt/$formula/bin/node" ] && use="$brew/opt/$formula/bin"
      ;;
  esac
  return 0
}
# Download a file with curl, else wget. Only https, except a local test server (MYPI_NODE_DIST).
download() { # url file
  case "$1" in
    https://*) secure=1 ;;
    http://127.0.0.1:* | http://localhost:*) secure=0 ;;
    *) die "Refusing to download $1: only https." ;;
  esac
  if command -v curl >/dev/null 2>&1; then
    if [ "$secure" = 1 ]; then
      curl --fail --location --silent --show-error --retry 2 --proto '=https' --tlsv1.2 --output "$2" "$1"
    else
      curl --fail --location --silent --show-error --output "$2" "$1"
    fi
  elif command -v wget >/dev/null 2>&1; then
    if [ "$secure" = 1 ]; then wget -q --https-only -O "$2" "$1"; else wget -q -O "$2" "$1"; fi
  else
    die "Installing Node needs curl or wget."
  fi
}
# MyPi's own Node: checked against its pinned checksum, put in place only once it runs.
get_node() {
  case "$platform" in
    linux-x64) want=$node_sha256_linux_x64 file="node-v$node_version-linux-x64.tar.gz" ;;
    darwin-arm64) want=$node_sha256_darwin_arm64 file="node-v$node_version-darwin-arm64.tar.xz" ;;
  esac
  url="${MYPI_NODE_DIST:-https://nodejs.org/dist}/v$node_version/$file"
  # Tests serve a stand-in from a local server, with its own checksum; only a local server may.
  case "$url" in http://127.0.0.1:* | http://localhost:*) want=${MYPI_NODE_SHA256:-$want} ;; esac
  echo "Installing Node $node_version for MyPi from nodejs.org, in $runtime."
  rm -rf "$runtime.new"
  mkdir -p "$runtime.new"
  if ! download "$url" "$runtime.new/$file"; then
    rm -rf "$runtime.new"
    die "Could not download $url."
  fi
  if [ "$(sha256 "$runtime.new/$file")" != "$want" ]; then
    rm -rf "$runtime.new"
    die "The Node download does not match its checksum; nothing was changed."
  fi
  tar -xf "$runtime.new/$file" -C "$runtime.new" --strip-components=1
  rm -f "$runtime.new/$file"
  if [ "$system" = Darwin ]; then xattr -dr com.apple.quarantine "$runtime.new" 2>/dev/null || true; fi
  if ! suits "$runtime.new/bin/node" strict; then
    rm -rf "$runtime.new"
    die "The Node MyPi downloaded does not run here.$skipped"
  fi
  printf 'node %s %s\n' "$node_version" "$want" >"$runtime.new/.mypi-runtime"
  # A running program keeps the old files; a new one finds the new Node at the same path.
  if [ -d "$runtime" ]; then mv "$runtime" "$runtime.old.$$"; fi
  mv "$runtime.new" "$runtime"
  rm -rf "$runtime.old.$$"
  use="$runtime/bin"
}
# MyPi's own Node, at the pinned version (a marked runtime that is older is replaced).
own_node() {
  if [ -f "$runtime/.mypi-runtime" ] && [ "$(cut -d' ' -f2 "$runtime/.mypi-runtime")" = "$node_version" ] &&
    suits "$runtime/bin/node" strict; then
    return 0
  fi
  if [ -d "$runtime" ] && [ ! -f "$runtime/.mypi-runtime" ]; then
    die "$runtime holds a Node MyPi did not install. Move it away, then run this again."
  fi
  get_node
}
# Which Node: MYPI_NODE (a path, or "own" for MyPi's), MyPi's own when installed, then one found
# here (PATH, Homebrew's node@24, nvm, fnm). With none that suits, MyPi installs its own.
node_dir=""
asked=${MYPI_NODE:-}
# `mypi upgrade` names the Node it runs on: MyPi's own is then handled as MyPi's own.
own_dir=$(cd "$runtime/bin" 2>/dev/null && pwd -P || true)
if [ -n "$asked" ] && [ "$asked" != own ] && [ -n "$own_dir" ] &&
  [ "$(cd "$(dirname "$asked")" 2>/dev/null && pwd -P || true)" = "$own_dir" ]; then
  asked=""
fi
if [ "$asked" = own ]; then
  own_node
  node_dir=$use
elif [ -n "$asked" ]; then
  if [ -x "$asked" ] && suits "$asked" any; then node_dir=$use; else die "MYPI_NODE=$asked is not Node 24.22 or newer.$skipped"; fi
elif [ -f "$runtime/.mypi-runtime" ]; then
  own_node
  node_dir=$use
elif [ -x "$runtime/bin/node" ] && suits "$runtime/bin/node" strict; then
  # A Node someone put there by hand: used as it is, never replaced.
  node_dir=$use
else
  for candidate in "$(command -v node 2>/dev/null || true)" /opt/homebrew/opt/node@24/bin/node \
    /usr/local/opt/node@24/bin/node "$HOME"/.nvm/versions/node/v24*/bin/node \
    "$HOME"/.local/share/fnm/node-versions/v24*/installation/bin/node \
    "$HOME/Library/Application Support/fnm/node-versions/"v24*/installation/bin/node; do
    if [ -n "$candidate" ] && [ -x "$candidate" ] && suits "$candidate" strict; then
      node_dir=$use
      break
    fi
  done
  if [ -z "$node_dir" ]; then
    [ -e "$runtime" ] && die "$runtime holds a Node MyPi did not install, and it does not suit. Move it away, then run this again.$skipped"
    [ -n "$skipped" ] && echo "No Node here suits MyPi:$skipped"
    get_node
    node_dir=$use
  fi
fi
[ -x "$node_dir/npm" ] || command -v npm >/dev/null 2>&1 ||
  echo "Note: npm was not found. Pi packages from npm need it (Node from nodejs.org includes it)."

bin_dir="$HOME/.local/bin"
bin="$bin_dir/$command_name"
mkdir -p "$bin_dir"
# What running programs use, read once (-ww: whole lines on macOS too). Without `ps`, nothing is
# removed or replaced.
if running=$(ps -A -ww -o args= 2>/dev/null); then ps_ok=1; else ps_ok=0; running=""; fi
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
  [ -d "$target" ] && in_use "$target" && die "$target is in use; not replacing it."
  rm -rf "$target.tmp"
  mkdir -p "$target.tmp"
  tar -xzf "$archive" -C "$target.tmp"
  # An archive downloaded in a browser passes macOS's quarantine mark to every file, which would
  # stop the native modules from loading. The checksum above already vouched for it.
  if [ "$system" = Darwin ]; then xattr -dr com.apple.quarantine "$target.tmp" 2>/dev/null || true; fi
  rm -rf "$target"
  mv "$target.tmp/mypi" "$target"
  rmdir "$target.tmp"
  printf '%s\n' "$actual" >"$target/.archive-sha256"
fi
name=$(basename "$target")

# MyPi runs on the Node chosen above, by its full path. That folder goes last on PATH, so commands
# in sessions and research still find your own node first (and this npm when you have none).
{
  echo '#!/bin/sh'
  echo "# MyPi launcher (install.sh): $name"
  echo "[ -x \"$node_dir/node\" ] || { echo \"MyPi's Node is gone ($node_dir). Install MyPi again to put one back.\" >&2; exit 1; }"
  echo "export MYPI_NODE_BIN=\"$node_dir/node\""
  echo "export PATH=\"\$PATH:$node_dir\""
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
# The startup file of the shell you use: zsh (the macOS default), bash, or bash on macOS.
case "${SHELL:-}" in
  */zsh) rc="~/.zshrc" ;;
  */bash) if [ "$system" = Darwin ]; then rc="~/.bash_profile"; else rc="~/.bashrc"; fi ;;
  *) if [ "$system" = Darwin ]; then rc="~/.zshrc"; else rc="~/.bashrc"; fi ;;
esac
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *)
    echo "Add $bin_dir to your PATH, then open a new terminal:"
    echo "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> $rc"
    ;;
esac
if [ "$system" = Darwin ]; then echo "Note: on macOS, research commands run without a sandbox."; fi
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
