#!/bin/sh
# Stand-in for ssh in tests: drop options, ignore the host, run the command locally as if remote.
# With FAKE_SSH_ARGS set, each -o option is appended to that file.
while [ $# -gt 0 ]; do
  case "$1" in
    -o)
      [ -n "$FAKE_SSH_ARGS" ] && printf '%s\n' "$2" >>"$FAKE_SSH_ARGS"
      shift 2
      ;;
    -p|-i|-l|-F) shift 2 ;;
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
