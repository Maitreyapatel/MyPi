# Install

New here? The [Get started guide](get-started.md) covers installing and the first steps. This page
is the reference.

## Requirements

- Linux x64, or a Mac with Apple silicon (M1 or newer) on macOS 13.5 or newer. Read
  [macOS](#macos) for what differs there. Intel Macs are not supported yet.
- git. On a Mac, the Command Line Tools have it: `xcode-select --install`.
- Nothing else: the installer uses your Node 24 if you have one, and otherwise installs its own, from nodejs.org.
- The first session of Pi (`mypi` in a terminal) gets two small programs that it searches files with, fd and ripgrep,
  from github.com. It does so once, and only when this computer has none.
- Optional, on Linux: bubblewrap (`sudo apt install bubblewrap`), so experiments run in a sandbox.

## Install

```sh
curl -fsSL https://mypi.orqira.dev/install.sh | sh
mypi doctor
```

That line downloads a small script and runs it. The script gets the release, checks it against its
checksum and runs the release's own installer. Nothing runs as root. Read it first if you like:
`curl -fsSL https://mypi.orqira.dev/install.sh`.

To do the same by hand (on a Mac, use `darwin-arm64` instead of `linux-x64`):

```sh
base=https://cloud.orqira.dev/download/v0.35.1
curl -fsSLO $base/mypi-0.35.1-linux-x64.tar.gz
curl -fsSLO $base/mypi-0.35.1-linux-x64.tar.gz.sha256
curl -fsSLO $base/install.sh
sh install.sh mypi-0.35.1-linux-x64.tar.gz
mypi doctor
```

The installer:

- checks the download against its checksum;
- picks a Node: yours if it is Node 24 (24.22 or newer) and built for this computer, found on your
  PATH, in Homebrew's `node@24`, nvm or fnm;
- without one, installs MyPi's own: the official Node 24 build from nodejs.org, checked against a
  checksum in the installer, in `~/.local/opt/mypi/runtime`. It changes nothing else on your
  computer, and a later install or `mypi upgrade` keeps it up to date;
- unpacks MyPi into `~/.local/opt/mypi/<release>/` and keeps the three newest releases;
- creates `~/.local/bin/mypi`, replacing the one from an earlier install;
- tells you if `~/.local/bin` is not on your PATH.

MyPi runs on the Node it picked, by its full path. That Node's folder goes last on PATH, so in
sessions and research your own `node` still comes first.

Options:

- `MYPI_NODE=/path/to/node sh install.sh …` picks a specific Node (24.22 or newer).
- `MYPI_NODE=own sh install.sh …` uses MyPi's own Node even when you have one.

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
rm -r ~/.local/opt/mypi/mypi-* ~/.local/opt/mypi/runtime
```

On a Mac with the login item, run `mypi remote off` first.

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

An archive is built for the computer that packs it, and its name says which: `linux-x64` or
`darwin-arm64` (a Mac with Apple silicon). The installer refuses an archive made for another
system.

## macOS

MyPi runs on Macs with Apple silicon (M1 or newer), macOS 13.5 or newer. The install line is the
same as on Linux. Intel Macs are not supported yet: the installer says so.

You need git: `xcode-select --install` gets Apple's Command Line Tools, which include it. `mypi
doctor` checks for them without opening the install dialog. Your files live in the same places as
on Linux ([Where things live](#where-things-live)).

### What is different on a Mac

| Part                 | On macOS                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| Research sandbox     | **There is none.** Experiments run in git worktrees only, and their commands can read your files. |
| Desktop alerts       | Shown through `osascript`. macOS lists them under Script Editor in its notification settings.     |
| Your sign-in         | Kept in the macOS Keychain (`security`), or in a private file when the Keychain is not reachable. |
| Opening the browser  | `open`, or `$BROWSER` when you set it.                                                            |
| Starting at login    | A login item (`~/Library/LaunchAgents/dev.mypi.<id>.plist`), shown under Login Items.             |
| Research on machines | The other machine must run Linux. Your Mac needs `ssh` and `rsync`.                               |

- **No sandbox.** bubblewrap is a Linux tool, and MyPi has no replacement for it on macOS.
  `mypi doctor` says so. Run research only on repositories and metric commands you trust. Sending
  the commands to a Linux machine you trust keeps them off your Mac
  ([Other machines](research.md#other-machines)).
- **Sign-in.** `mypi login` stores the token in your login Keychain as the item `mypi-team`. Over
  ssh the Keychain is often locked; MyPi then keeps the token in a file only you can read, under
  `~/.config/mypi/team`. `MYPI_TEAM_KEYRING=off` always uses the file.
- **Alerts.** `mypi notify test` sends one. If none appears, allow notifications for Script Editor
  in System Settings > Notifications. Phone alerts work as on Linux.
- **Starting at login.** `mypi remote on` asks whether MyPi should start when you log in. macOS
  then lists it under System Settings > General > Login Items (allow it there if you turned
  background items off). The login item checks on the background service every two minutes and
  starts it again if it stopped. It gets your login shell's PATH and variables, so Homebrew tools
  work in sessions started from the dashboard. `mypi daemon stop` stops the service until your
  next login; `mypi remote off` removes the login item.
- **Folders macOS protects.** A session or research run started from the dashboard runs under the
  login item. For a project in Documents, Desktop or Downloads, macOS may ask whether "node" may
  open files there, or refuse quietly. Allow it, or keep projects elsewhere (for example in
  `~/code`).
- **A browser download.** The install line uses curl, so macOS does not mark the files. If you
  downloaded an archive in a browser, the installer removes that mark after the checksum matched.
