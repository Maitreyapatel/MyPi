# MyPi

**Pi that remembers how you work and runs experiments while you sleep.**

MyPi is a command-line tool and a small local service around the
[Pi](https://github.com/earendil-works/pi) coding agent. Pi itself is not forked. MyPi adds:

- **Memory you can see and correct.** MyPi learns notes from your sessions (preferences,
  conventions, decisions, lessons, commands) and adds the relevant ones to each message. You see
  what it recalled, and every change can be undone.
- **A research team.** Give it a repository and a goal. Several agents try changes in private
  copies. MyPi measures each one, keeps only real improvements and writes a report.
- **A local dashboard.** `mypi ui` shows your memories by project, your research runs live, and an
  assistant that answers questions about both.
- **The same memory in Claude Code and Codex.** `mypi connect` adds MyPi's tools there and brings
  your notes to each prompt.
- **Team sync.** Share what your agents learn about a repository with your teammates.

## Status

Public beta. MyPi is developed and tested on Linux x64. Expect changes between releases; the
[changelog](CHANGELOG.md) lists them.

macOS (Apple silicon and Intel) is experimental. The code for it is written and unit-tested on
Linux, but the authors have not yet run MyPi on a real Mac. The Releases page has no macOS
download: build it on your Mac, or take the archive a hand-started CI job builds. Research has no
sandbox there. See [macOS (experimental)](docs/user/install.md#macos-experimental).

## Install

You need:

- Linux x64 with git;
- [Node 24.22 or newer](https://nodejs.org);
- `bubblewrap` for sandboxed research on Linux (`sudo apt install bubblewrap`). Without it,
  experiments still run, in git worktrees only.

```sh
curl -fsSL https://cloud.orqira.dev/install.sh | sh
mypi doctor
```

The script downloads MyPi, checks it against its checksum and creates `~/.local/bin/mypi`. Nothing
runs as root. To read it first, or to install by hand: [install](docs/user/install.md).

The first start asks once: sign in to MyPi Cloud, or stay local. Details and
options: [install](docs/user/install.md).

## Quick start

```sh
cd your-project
mypi
```

1. Type `/login` and pick a model provider (a subscription or an API key). You do this once.
2. Ask something about the project and work as usual.
3. Watch the status line: `🧠 3 recalled · 1 saved`. A `Recalled 3: …` line under your message
   shows which notes were used.
4. Type `/memory` to see what was recalled, and to fix or forget a note.
5. Run `mypi ui` for the dashboard: Home, Memories, Research, Ask MyPi (`Ctrl K`) and Help.

The [Get started guide](docs/user/get-started.md) walks through all of it, including a first
research run.

## What stays on your computer

- Your notes, session transcripts, research runs and settings are files on your computer. Notes
  live in `~/MyPi/Personal`.
- MyPi needs no account. It uses the model login you already have in Pi.
- Text goes to your model provider only in model calls made with your own login.
- Apart from those model calls, notes about you and transcripts are never stored off the computer.
  That holds with or without a team. With remote use on, they pass through to browsers you paired.
- Pi checks for new model lists and package updates in the background. `PI_OFFLINE=1` turns that
  off.

More in [SECURITY.md](SECURITY.md).

## Signing in (optional)

```sh
mypi login https://your-server    # MyPi Cloud, or a server your organisation runs
```

Signed in, the project notes of each repository you work in sync to a private workspace: the same
notes on all your computers, and a web dashboard. `mypi cloud` shows what syncs and `mypi cloud off`
stops a repository. Notes about you, your conversations and your source files are never stored
there. With [remote use](docs/user/remote.md) on, you can open this computer from the dashboard,
and watch, type into and start your Pi [sessions](docs/user/sessions.md) from your phone.
More in [MyPi Cloud](docs/user/cloud.md).

## Working with a team

In a shared repository, what your agents learn reaches your teammates' agents: conventions,
decisions, research results and dead ends. A teammate or admin sends you an invite link:

```sh
mypi team join LINK
```

Project notes leave your computer only for projects you joined or shared. Notes with secrets are
blocked before they go.

Team sync needs a server. That is MyPi Cloud, or a team edition your organisation runs. Both are
separate, closed-source products, and this repository has no server. The contract between client
and server is open: see `packages/protocol` and the
[decision record](docs/adr/0001-open-client-closed-platform.md). More in [Teams](docs/user/team.md).

## Docs

- [Get started](docs/user/get-started.md) · [Install](docs/user/install.md) ·
  [Memory](docs/user/memory.md) · [Research](docs/user/research.md) ·
  [Assistant](docs/user/assistant.md) · [Claude Code and Codex](docs/user/other-agents.md) ·
  [MyPi Cloud](docs/user/cloud.md) · [Teams](docs/user/team.md) · [Pi packages and settings](docs/user/packages-and-settings.md) ·
  [All commands](docs/user/commands.md) · [Troubleshooting](docs/user/troubleshooting.md)
- For developers: [architecture](docs/dev/architecture.md), [rules for changes](AGENTS.md),
  [changelog](CHANGELOG.md), [decisions](docs/adr/).

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup,
the checks to run and where things live. Report security problems privately, as
[SECURITY.md](SECURITY.md) describes.

## License

[MIT](LICENSE). MyPi builds on Pi (`@earendil-works/pi-coding-agent`), which is also MIT licensed.
