# MyPi

**Give agents a goal. MyPi checks their work and keeps what was learned.**

Point MyPi at a number in your repository: test time, a benchmark, a size, a score. Agents try
changes in private copies. MyPi measures each one, keeps only what beats the noise, and writes a
report.

One loop: **Goal → Try → Check → Keep → Learn.** Two rules: nothing counts until it is checked, and
nothing checked is forgotten.

- **Goal.** `mypi try` finds goals it can measure in your repository, from its own tests,
  benchmarks, coverage and lint. Or bring your own: a number to move, a check to pass, or a
  question.
- **Try.** A run gives the goal to a few agents. Each makes one change in a private copy of your
  repository.
- **Check.** MyPi, not the agents, measures every change and compares it with the noise. A Build
  can also get a second opinion from another agent.
- **Keep.** Only real gains are kept, on one result branch with a line to merge it. Watch measures
  the result again as later commits land.
- **Learn.** Every attempt stays with its project, with what was expected and what was measured.
  The next run starts from it. Notes keep a track record: how often each was recalled, used and
  confirmed.

It works with the agent you already use: Claude Code, Codex, or the [Pi](https://github.com/earendil-works/pi)
coding agent that comes with MyPi. It does not replace it. MyPi is a command-line tool and a small
local service; Pi itself is not forked.

## Quick start

```sh
curl -fsSL https://cloud.orqira.dev/install.sh | sh
cd your-project
mypi try
```

- `mypi try` says which agent will do the work: Claude Code or Codex when you are signed in, or Pi
  with a model.
- It measures goals in a copy of the repository and shows up to three, each with its value and its
  noise. Finding goals calls no model.
- Pick one, and a small run starts: up to 10 attempts or 30 minutes, with 2 agents.
- It ends with a kept change on its own branch, or an honest "nothing beat the noise" and what was
  tried.

No repository at hand? `mypi try --sample` makes a small one in `~/mypi-sample`. In the browser,
`mypi ui` → **Find a goal for me** on Today does the same. The
[Get started guide](docs/user/get-started.md) walks through it.

## Also in MyPi

- **Memory in every session.** Run `mypi` in a project for a Pi session. The first time, type
  `/login` and pick a model provider (a subscription or an API key). MyPi learns notes from your
  sessions (preferences, conventions, decisions, lessons, commands) and adds the relevant ones to
  each message. The status line shows `🧠 3 recalled · 1 saved`, and a `Recalled 3: …` line under
  your message shows which notes were used. `/memory` lets you fix or forget a note, and every
  change can be undone. See [Knowledge](docs/user/memory.md).
- **Other agents.** `mypi connect` brings the same notes and MyPi's tools to Claude Code and Codex,
  and MyPi learns from their sessions too. They can also do a run's work. See
  [Claude Code and Codex](docs/user/other-agents.md).
- **The dashboard.** `mypi ui` opens Today, Work, Knowledge, your projects and Help. Today shows
  what needs you, what runs and what changed. Work has your runs and sessions, and Knowledge what
  was tried and your notes. Ask MyPi (`Ctrl K`) answers questions about all of it. See
  [Today](docs/user/today.md).
- **The cloud and teams.** Sign in to have your notes on every computer and a web dashboard. Share
  a repository's notes and run results with your teammates. See
  [Signing in](#signing-in-optional) and [Working with a team](#working-with-a-team).

## Status

Public beta, for Linux x64 and Macs with Apple silicon. Expect changes between releases; the
[changelog](CHANGELOG.md) lists them.

On a Mac, runs have no sandbox, and Intel Macs are not supported yet. See
[macOS](docs/user/install.md#macos).

## Install

You need:

- Linux x64, or a Mac with Apple silicon on macOS 13.5 or newer, with git;
- nothing else: the installer uses your Node 24 or installs its own;
- `bubblewrap` for sandboxed runs on Linux (`sudo apt install bubblewrap`). Without it, experiments
  still run, in git worktrees only.

```sh
curl -fsSL https://cloud.orqira.dev/install.sh | sh
mypi doctor
```

The script downloads MyPi, checks it against its checksum and creates `~/.local/bin/mypi`. Nothing
runs as root. `mypi doctor` checks the install. To read the script first, or to install by hand:
[install](docs/user/install.md).

The first time you start `mypi` in a terminal, it asks once: sign in to MyPi Cloud, or stay local.
Details and options: [install](docs/user/install.md).

## What stays on your computer

- Your notes, session transcripts, runs and settings are files on your computer. Notes
  live in `~/MyPi/Personal`.
- MyPi needs no account. It uses the sign-in your agent already has: Pi's model login, or Claude
  Code's or Codex's own.
- Text goes to your model provider only in model calls made with your own login.
- Transcripts and the archive never leave the computer, apart from those model calls.
  With remote use on, what you look at passes through to browsers you paired.
- Signed in, your notes, notes about you and session summaries sync to your private workspace,
  which only you see. Notes about you and summaries never go to a team. Your MyPi can use one to answer a
  teammate only when you send that answer, or where you allowed it.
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
session summaries never go to a team. Notes with secrets are blocked before they go. Teammates can ask
your MyPi for an answer or for work, once you turn it on: you choose what it may use, and who gets more.

Team sync needs a server. That is MyPi Cloud, or a team edition your organisation runs. Both are
separate, closed-source products, and this repository has no server. The contract between client
and server is open: see `packages/protocol` and the
[decision record](docs/adr/0001-open-client-closed-platform.md). More in [Teams](docs/user/team.md).

## Docs

- [Get started](docs/user/get-started.md) · [Install](docs/user/install.md) ·
  [Today](docs/user/today.md) · [Research runs](docs/user/research.md) · [Evidence](docs/user/evidence.md) ·
  [Knowledge](docs/user/memory.md) · [Assistant](docs/user/assistant.md) ·
  [Claude Code and Codex](docs/user/other-agents.md) ·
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
