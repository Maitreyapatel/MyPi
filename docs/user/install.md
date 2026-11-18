# Install

New here? The [Get started guide](get-started.md) covers installing and the first steps. This page
is the reference.

## Requirements

- Linux x64 with git. On a Mac, read [macOS (experimental)](#macos-experimental) first.
- Node 24.22 or newer, with npm for Pi packages from npm. `nvm install 24`, or the download for
  your system from [nodejs.org](https://nodejs.org).
- Optional, on Linux: bubblewrap (`sudo apt install bubblewrap`), so experiments run in a sandbox.

## Install

```sh
curl -fsSL https://cloud.orqira.dev/install.sh | sh
mypi doctor
```

That line downloads a small script and runs it. The script gets the release, checks it against its
checksum and runs the release's own installer. Nothing runs as root. Read it first if you like:
`curl -fsSL https://cloud.orqira.dev/install.sh`.

To do the same by hand:

```sh
base=https://cloud.orqira.dev/download/v0.17.1
curl -fsSLO $base/mypi-0.17.1-linux-x64.tar.gz
curl -fsSLO $base/mypi-0.17.1-linux-x64.tar.gz.sha256
curl -fsSLO $base/install.sh
sh install.sh mypi-0.17.1-linux-x64.tar.gz
mypi doctor
```

The installer:

- checks the download against its checksum;
- finds Node 24.22+ (`MYPI_NODE`, a Node in `~/.local/opt/mypi/runtime`, your PATH, nvm or fnm);
- unpacks MyPi into `~/.local/opt/mypi/<release>/` and keeps the three newest releases;
- creates `~/.local/bin/mypi`, replacing the one from an earlier install;
- tells you if `~/.local/bin` is not on your PATH.

Options:

- `MYPI_NODE=/path/to/node sh install.sh …` picks a specific Node.

## Update

```sh
mypi upgrade
```

It reads the list of releases, checks its signature against the MyPi release key built into your
MyPi, and says what changed. Then it asks, copies each of your memories, downloads the release,
checks both files against the signed list, installs it, and hands each background service over to
it. Nothing stops: open Pi sessions, Claude Code and Codex keep working, and new sessions use the
new release. `mypi upgrade --check` only says whether a newer MyPi is out.

When you are signed in, MyPi learns of a new release from the server it already uses. `mypi
doctor`, `mypi cloud` and the first Pi session of the day then say so. Running the install line
again also works. `mypi update` updates Pi packages, not MyPi.

An upgrade never removes or changes a release that a running program uses. Older releases are
removed by a later install once nothing runs from them.

When a new release has to change how your memory is stored, it first makes a copy of it. Later MyPi
releases also refuse a memory that a newer one changed in a way they cannot use, and say which
release to install. `mypi memory backups` lists the copies, and `mypi memory restore NAME` puts one back (what is
there now is kept in a copy first).

A running research run keeps its version until its background process restarts; then it moves to
the new one. To move it at once, pause it (`mypi research pause NAME`), wait until it says paused,
then resume it (`mypi research resume NAME`). Paused time does not count against its hours.

## Uninstall

```sh
rm ~/.local/bin/mypi
rm -r ~/.local/opt/mypi/mypi-*
```

Your data stays where it is: notes in `~/MyPi/Personal`, research runs and logs in
`~/.local/share/mypi`, settings in `~/.config/mypi`, Pi's own folder in `~/.pi/agent`. Delete those
too to remove everything.

## Where things live

| What                                  | Where                                             |
| ------------------------------------- | ------------------------------------------------- |
| Your notes (`mypi.sqlite`)            | `~/MyPi/Personal`                                 |
| Pi logins, models, settings, packages | `~/.pi/agent` (shared with `pi`)                  |
| Session transcripts and run data      | `~/.local/share/mypi/contexts/<id>/`              |
| Daily backups of your notes           | `~/.local/share/mypi/contexts/<id>/v5/backups`    |
| Background service log                | `~/.local/share/mypi/contexts/<id>/v5/daemon.log` |
| Which memories exist                  | `~/.config/mypi/contexts/`                        |

## From source

```sh
pnpm install
pnpm build
bin/mypi-dev doctor        # runs the CLI from the TypeScript sources
pnpm release:next          # builds, checks and installs it in a home of its own (.local/mypi-next)
```

You need Node 24.22 or newer and pnpm 10. `CONTRIBUTING.md` in the source repository has the steps.

An archive is built for the computer that packs it, and its name says which: `linux-x64`,
`darwin-arm64` (a Mac with Apple silicon) or `darwin-x64` (an Intel Mac). The installer refuses an
archive made for another system.

## macOS (experimental)

MyPi is developed and tested on Linux. The macOS parts are written and unit-tested there, with the
system faked. **The authors have not yet run MyPi on a real Mac.** Expect rough edges, and please
[report](https://github.com/Maitreyapatel/MyPi/issues) what you find.

### Get a build

The Releases page has no macOS download. Either:

- **Build it on your Mac**, as in [From source](#from-source). `bin/mypi-dev` runs MyPi from the
  checkout, and `pnpm release:next` installs it in a home of its own, run as `.local/mypi-next`.
  Build on the Mac itself: an archive packed on Linux does not run on macOS.
- **Take the archive from CI.** The `ci` workflow is started by hand: Actions → ci → Run workflow →
  `macos-smoke`. It packs and checks a `darwin-arm64` archive and keeps it as the artifact
  `mypi-macos-experimental`. Unzip it and run `sh install.sh mypi-…-darwin-arm64.tar.gz`. This job
  is new and had not run when this page was written. For an Intel Mac, build from source.

You need git and Node 24.22 or newer, as on Linux. Your files live in the same places
([Where things live](#where-things-live)).

### What is different on a Mac

| Part                 | On macOS                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| Research sandbox     | **There is none.** Experiments run in git worktrees only, and their commands can read your files. |
| Desktop alerts       | Shown through `osascript`. macOS lists them under Script Editor in its notification settings.     |
| Your sign-in         | Kept in the macOS Keychain (`security`), or in a private file when the Keychain is not reachable. |
| Opening the browser  | `open`, or `$BROWSER` when you set it.                                                            |
| Research on machines | The other machine must run Linux. Your Mac needs `ssh` and `rsync`; this is the least checked.    |

- **No sandbox.** bubblewrap is a Linux tool, and MyPi has no replacement for it on macOS.
  `mypi doctor` says so. Run research only on repositories and metric commands you trust. Sending
  the commands to a Linux machine you trust keeps them off your Mac
  ([Other machines](research.md#other-machines)).
- **Sign-in.** `mypi login` stores the token in your login Keychain as the item `mypi-team`. Over
  ssh the Keychain is often locked; MyPi then keeps the token in a file only you can read, under
  `~/.config/mypi/team`. `MYPI_TEAM_KEYRING=off` always uses the file.
- **Alerts.** Allow notifications for Script Editor if none appear. Phone alerts work as on Linux.

Everything else (memory, the dashboard, Claude Code and Codex, team sync) uses the same code as on
Linux and is expected to work, but has not been checked on a Mac either.
