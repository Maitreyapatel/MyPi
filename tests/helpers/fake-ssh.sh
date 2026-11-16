#!/bin/sh
# Stand-in for ssh in tests: drop options, ignore the host, run the command locally as if remote.
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-p|-i|-l|-F) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
[ "$1" = "--" ] && shift
if [ -n "$FAKE_SSH_FAIL" ]; then
  echo "fake ssh: connection closed" >&2
  exit 255
fi
export HOME="$FAKE_REMOTE_HOME"
mkdir -p "$HOME" && cd "$HOME"
exec sh -c "$*"
