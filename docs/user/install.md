# Install

New here? The [Get started guide](get-started.md) covers installing and the first steps. This page
is the reference.

## Requirements

- Linux x64 with git. macOS is experimental and runs [from source](#from-source) only.
- Node 24.22 or newer, with npm for Pi packages from npm. `nvm install 24`, or the Linux download from
  [nodejs.org](https://nodejs.org).
- Optional: bubblewrap (`sudo apt install bubblewrap`), so experiments run in a sandbox.

## From a release

```sh
base=https://github.com/Maitreyapatel/MyPi/releases/download/v0.14.0
curl -fsSLO $base/mypi-0.14.0-linux-x64.tar.gz
curl -fsSLO $base/mypi-0.14.0-linux-x64.tar.gz.sha256
curl -fsSLO $base/install.sh
sh install.sh mypi-0.14.0-linux-x64.tar.gz
mypi doctor
```

The three files (the archive, its `.sha256` and `install.sh`) are also on the
[Releases](https://github.com/Maitreyapatel/MyPi/releases) page. The installer:

- checks the download against its checksum;
- finds Node 24.22+ (`MYPI_NODE`, a Node in `~/.local/opt/mypi/runtime`, your PATH, nvm or fnm);
- unpacks MyPi into `~/.local/opt/mypi/<release>/` and keeps the three newest releases;
- creates `~/.local/bin/mypi`, replacing the one from an earlier install;
- tells you if `~/.local/bin` is not on your PATH.

Options:

- `--side-by-side` installs as `mypi-next` and leaves `mypi` alone, to try a release first.
- `MYPI_NODE=/path/to/node sh install.sh …` picks a specific Node.

## Update

Download the newer release and run its `install.sh` the same way. Your notes, runs and settings stay.
`mypi update` updates Pi packages, not MyPi.

A research run keeps the version it started with. To move a running run to the new version, pause it
(`mypi research pause NAME`), install, then resume it (`mypi research resume NAME`); paused time does
not count against its hours.

## Uninstall

```sh
rm ~/.local/bin/mypi
rm -r ~/.local/opt/mypi/mypi-0.14.0-linux-x64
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
pnpm release:next          # builds, checks and installs a release as mypi-next
```

You need Node 24.22 or newer and pnpm 10. See [CONTRIBUTING.md](../../CONTRIBUTING.md).
