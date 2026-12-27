# Get started

<!-- cloud -->

First, create your account on [MyPi Cloud](https://cloud.orqira.dev). It is free during the beta, for one person or a
team of up to 10. Then install MyPi, and run `mypi login`: your notes follow you to every computer, and you can
[invite your team](#with-your-team).

<!-- /cloud -->
<!-- own: First, open your invite link, install MyPi and sign it in to your team's server: [Welcome](welcome.md) has the lines. -->

These three steps take you to a first research run. They work without an account too. New to MyPi?
[Welcome](welcome.md) explains what it is.

1. [Install](#1-install)
2. [An agent to do the work](#2-an-agent-to-do-the-work)
3. [Pick a repository and a goal](#3-pick-a-repository-and-a-goal)

The browser view (`mypi ui`) shows the same steps on Today and ticks them off as you go, until your
first run has finished. `mypi status` says which one is next.

## 1. Install

```sh
curl -fsSL https://mypi.orqira.dev/install.sh | sh
```

You need Linux x64 or a Mac with Apple silicon, and git. The installer checks the download, uses
your Node 24 or installs its own, and creates `~/.local/bin/mypi`. To check the install at any
time, run `mypi doctor`. More: [install](install.md), and [macOS](install.md#macos) on a Mac.

## 2. An agent to do the work

MyPi uses Claude Code or Codex when you are signed in to one. Sign in with its own command:

```sh
claude auth login
codex login
```

Or use Pi, which comes with MyPi: run `mypi`, type `/login` and pick a provider, such as
**OpenAI → Sign in with ChatGPT**. More: [Claude Code and Codex](other-agents.md).

## 3. Pick a repository and a goal

In a git repository of yours:

```sh
mypi try
```

- **What it shows:** which agent will do the work, then up to three goals MyPi can measure. Each
  has its value now, its noise between identical runs, and how long one measure takes. They come
  from the repository's own tooling: make failing tests pass, its benchmark, test time, coverage or
  lint problems.
- **How long:** measuring takes a few minutes, in a copy of the repository. Pick a goal and a small
  run starts: up to 10 attempts or 30 minutes, with 2 agents.
- **What it costs:** finding goals calls no model. The run's agents and its lead use your agent's
  sign-in or model login, as your own sessions do.
- **How it ends:** with a change that beat the noise, on its own branch with a line to merge it.
  Or with an honest "nothing beat the noise", what was tried, and what the agents said when they
  gave up on an attempt. Then try another goal.
- **What it leaves:** the run's spec, in `.mypi/research/` in your repository. Commit `.mypi/` to
  run it again later, or add `.mypi/` to .gitignore.

In the browser: `mypi ui`, then **Find a goal for me** on Today. No repository at hand? `mypi try
--sample` makes a small one with a slow function in `~/mypi-sample`. Nothing found? Describe your
goal with `mypi research setup "make the build faster"`. More: [runs](research.md).

## With your team

<!-- cloud -->

**One person makes the team,** here or in the dashboard under **Teams**. The last line prints a link for one
teammate, who opens it, creates an account and installs MyPi:

```sh
mypi login
mypi team create "My team"
mypi team invite --team "My team"
```

Your team has [a server of its own](team.md#your-teams-server)? Then the team is there already. Sign in with
`mypi team login ADDRESS`. Without an address, `mypi login` goes to MyPi Cloud.

<!-- /cloud -->
<!-- own: **Your team is here already.** An owner or an admin invites people in the dashboard, under **Teams**, or with `mypi team invite --team org`. -->

**Each person then lets teammates ask them.** Your MyPi answers from your notes in the projects you share. So write down
what they would ask you, share the project, and turn your MyPi on:

```sh
cd your-project
mypi remember "Staging runs on port 4310"
mypi team share
mypi team agent on
```

`mypi team share` shows which notes go, and asks first. In more than one team? Add `--team NAME`. A note you write later reaches the team after 10 minutes, so you
can still keep it back.

Now anyone in the team can ask: `mypi team ask NAME "Which port does staging use?"`. `NAME` is a teammate's name; the first
name is enough. A question with no note goes to that person, with a draft. More in
[Teams](team.md#your-mypi-and-your-teammates).

## More

- **Sessions with memory:** run `mypi` in a project folder. Pi then recalls your notes with each
  message and learns from the session. See [memory](memory.md).
- **Remember something:** `mypi remember "We deploy on Tuesdays"`, then `mypi recall "deploy"`.
<!-- cloud -->
- **MyPi Cloud and teams:** `mypi login` syncs your notes to every computer and gives you a
dashboard. A team starts with `mypi team create NAME`. See [MyPi Cloud](cloud.md) and [teams](team.md).
<!-- /cloud -->
- **Memory in Claude Code and Codex:** `mypi connect` gives them your notes and MyPi's tools, and
  MyPi learns from their sessions. See [Claude Code and Codex](other-agents.md).
- **The browser view:** `mypi ui` opens Today, Work, Knowledge, your projects, Ask MyPi (`Ctrl K`)
  and these guides. See [assistant](assistant.md).
- **Alerts on your phone:** install the free [ntfy](https://ntfy.sh) app, then
  `mypi settings ntfy-topic your-topic` and `mypi notify test`.
- **Search by meaning:** `mypi memory install-search` downloads a small local model (about 90 MB).
- **Use this computer from any browser:** `mypi remote on`, then pair the browser. See
  [remote use](remote.md).
- **Pi packages:** `mypi install npm:some-package` adds a Pi extension, skill or theme. See
  [Pi packages and settings](packages-and-settings.md).
- **Every command:** `mypi help all`, or [all commands](commands.md).

## Words used in these guides

| Word                     | Meaning                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------- |
| Note                     | One thing MyPi remembers: a preference, convention, decision, lesson, fact, command |
| Project                  | A git repository or a folder; clones and worktrees of the same repo share notes     |
| Topic                    | A group of related notes inside a project, made by MyPi                             |
| Recall                   | Adding the relevant notes to your message                                           |
| Learning                 | MyPi reading a finished session and saving notes from it                            |
| Memory folder            | Where your notes live (`~/MyPi/Personal`)                                           |
| Pi folder                | Pi's own folder for logins, models and packages (`~/.pi/agent`), shared with `pi`   |
| Run                      | One job of agents on one repo, with its own result branch                           |
| Spec                     | The run's plan: goal, metric command, which files may change, budget                |
| Metric                   | The command that prints the number MyPi tries to improve                            |
| Agent                    | A model session that makes one change and submits it                                |
| Lead                     | The agent that plans a run, reads results and talks with you                        |
| Mode                     | How much a run waits for you: Ask, Auto or Full auto                                |
| Background service       | The small MyPi process that keeps memory and runs going; it starts on its own       |
| Memory (another context) | Most people have one; `--context NAME` picks another                                |
| Team project             | A repository your team shares; its project notes reach your teammates               |
