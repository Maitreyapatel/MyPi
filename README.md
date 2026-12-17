# MyPi

**Pi that remembers how you work and runs experiments while you sleep.**

MyPi is a command-line tool and a small local service around the
[Pi](https://github.com/earendil-works/pi) coding agent. Pi itself is not forked. MyPi adds:

- **Memory you can see and correct.** MyPi learns notes from your sessions (preferences,
  conventions, decisions, lessons, commands) and adds the relevant ones to each message. You see
  what it recalled, and every change can be undone.
- **Runs: a team of agents on one goal.** Give it a repository and a goal. Several agents try
  changes in private copies. MyPi measures each one, keeps only real improvements and writes a
  report.
- **A local dashboard.** `mypi ui` shows what needs you, your runs and sessions live, your notes by
  project, and an assistant that answers questions about all of it.
- **The same memory in Claude Code and Codex.** `mypi connect` adds MyPi's tools there and brings
  your notes to each prompt.
- **Team sync.** Share what your agents learn about a repository with your teammates.

## Status

Public beta, for Linux x64 and Macs with Apple silicon. Expect changes between releases; the
[changelog](CHANGELOG.md) lists them.

On a Mac, research has no sandbox, and Intel Macs are not supported yet. See
[macOS](docs/user/install.md#macos).

## Install

You need:

- Linux x64, or a Mac with Apple silicon on macOS 13.5 or newer, with git;
- nothing else: the installer uses your Node 24 or installs its own;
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
5. Run `mypi ui` for the dashboard: Today, Work, Knowledge, your projects, Ask MyPi (`Ctrl K`) and
   Help.

The [Get started guide](docs/user/get-started.md) walks through all of it, including a first
run.

## What stays on your computer

- Your notes, session transcripts, runs and settings are files on your computer. Notes
  live in `~/MyPi/Personal`.
- MyPi needs no account. It uses the model login you already have in Pi.
- Text goes to your model provider only in model calls made with your own login.
- Transcripts and the archive never leave the computer, apart from those model calls.
  With remote use on, what you look at passes through to browsers you paired.
- Signed in, your notes, notes about you and session summaries sync to your private workspace,
  which only you see. Notes about you and summaries never reach a team.
- Pi checks for new model lists and package updates in the background. `PI_OFFLINE=1` turns that
  off.

More in [SECURITY.md](SECURITY.md).

## Signing in (optional)

```sh
mypi login https://your-server    # MyPi Cloud, or a server your organisation runs
```

Sign in once. Every project you work in then syncs to a private workspace, whichever agent works
there, with notes about you and your session summaries. You get the same notes on all your
computers, and a web dashboard. Only you see the workspace; the people who run the server can read
it. `mypi cloud` shows what syncs and why not. `mypi cloud off` stops a project, and
`mypi cloud me off` keeps notes about you on this computer. Your conversations and your source
files are never stored there. With [remote use](docs/user/remote.md) on, you can open this computer
from the dashboard, and watch, type into and start your Pi [sessions](docs/user/sessions.md) from
your phone. More in [MyPi Cloud](docs/user/cloud.md).

## Working with a team

In a shared repository, what your agents learn reaches your teammates' agents: conventions,
decisions, the results of runs and dead ends. A teammate or admin sends you an invite link:

```sh
mypi team join LINK
```

A team gets the notes of projects you share with it, and its handbook. Notes about you and your
session summaries never reach a team. Notes with secrets are blocked before they go.

Team sync needs a server. That is MyPi Cloud, or a team edition your organisation runs. Both are
separate, closed-source products, and this repository has no server. The contract between client
and server is open: see `packages/protocol` and the
[decision record](docs/adr/0001-open-client-closed-platform.md). More in [Teams](docs/user/team.md).

## Docs

- [Get started](docs/user/get-started.md) · [Install](docs/user/install.md) ·
  [Memory](docs/user/memory.md) · [Runs](docs/user/research.md) ·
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
