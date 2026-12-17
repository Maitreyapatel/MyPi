# Get started

Six steps, each with commands you can copy as they are. The first three take about five minutes;
do the rest when you want them. New to MyPi? [Welcome](welcome.md) explains what it is.

1. [Install](#1-install)
2. [Start a session](#2-start-a-session)
3. [Learn something](#3-learn-something)
4. [Set up the cloud and invite a teammate](#4-set-up-the-cloud-and-invite-a-teammate)
5. [Connect Claude Code or Codex](#5-connect-claude-code-or-codex)
6. [Try a run](#6-try-a-run)

The browser view (`mypi ui`) shows the same six steps on Today and ticks them off as you go, until
your first run has finished.
`mypi status` says which one is next.

## 1. Install

```sh
curl -fsSL https://cloud.orqira.dev/install.sh | sh
```

You need Linux x64 or a Mac with Apple silicon, and git. The installer checks the download, uses
your Node 24 or installs its own, and creates `~/.local/bin/mypi`. To check the install at any
time, run `mypi doctor`. More: [install](install.md), and [macOS](install.md#macos) on a Mac.

## 2. Start a session

In a project folder (a git repository):

```sh
mypi
```

- The first time, MyPi asks whether to sign in to MyPi Cloud or stay local. Staying local sends
  nothing; you can sign in later (step 4). Signed in, every project you work in syncs on its own.
- Then type `/login` and pick **OpenAI → Sign in with ChatGPT**, or another provider. On a machine
  without a browser, open the link it prints on another computer.
- Ask something about the project, as you would in Pi. The status line shows
  `🧠 3 recalled · 1 saved`: notes added to your message, and notes MyPi saved.

MyPi uses **gpt-6.1-sol** with high thinking unless you pick another model with `/model`. Your login
is kept in Pi's own folder (`~/.pi/agent`), which plain `pi` uses too.

## 3. Learn something

Tell MyPi something worth keeping, then ask for it back:

```sh
mypi remember "We deploy on Tuesdays"
mypi recall "deploy"
```

- In a session, `/remember we deploy on Tuesdays` does the same.
- MyPi also learns by itself: when a session goes quiet for two minutes, it saves conventions,
  decisions, lessons and useful commands. That is one model call per session.
- Fix what it learned: `/memory` in a session, `mypi memory list` in a terminal, or **Knowledge**
  in `mypi ui`. `mypi memory undo` takes back the last change. More: [memory](memory.md).

## 4. Set up the cloud and invite a teammate

Sign in to MyPi Cloud. Your notes then follow you to every computer, and you get a dashboard at
[cloud.orqira.dev/app](https://cloud.orqira.dev/app):

```sh
mypi login
```

One screen then says what syncs and what stays. Every project you work in joins on its own.

Make a team, move this project into it, and make an invite link to send. Run the last two in the
project folder:

```sh
mypi team create "My team"
mypi team share --team "My team"
mypi team invite
```

- `team share` shows what goes to the team first. Notes about you and your session summaries
  never reach the team.
- Your teammate opens the link, makes an account and runs `mypi login`. With MyPi installed,
  `mypi team join LINK` does both.
- The dashboard does the same: **Teams → New team**, then the team's **Invites** tab.

More: [Teams](team.md) and [MyPi Cloud](cloud.md).

## 5. Connect Claude Code or Codex

```sh
mypi connect
```

Claude Code and Codex then get your notes with each prompt and MyPi's tools, and MyPi learns from
their sessions. `mypi connect --dry-run` shows what would change first, and `--remove` takes it out.
More: [Claude Code and Codex](other-agents.md).

## 6. Try a run

MyPi can work on a goal while you do something else. Agents try changes in private copies of your
repository and keep only the ones that improve a number you care about. In the project folder:

```sh
mypi research setup "make the tests faster"
```

An agent looks at the repository, agrees on a goal and a number with you, and starts the run when
you say yes. `mypi research status` shows how it goes. In the browser:
**Work → New run → Talk it through**.

When the run ends you get the result on its own git branch, and a report that says whether the gain
is real. More: [runs](research.md).

## More

- **The browser view:** `mypi ui` opens Today, Work, Knowledge, your projects, Ask MyPi (`Ctrl K`)
  and these guides. Today lists what needs you, what is running and what happened since you left.
  Work lists your runs and sessions. Each project has a page with its work, notes and settings. See
  [assistant](assistant.md).
- **Alerts on your phone:** install the free [ntfy](https://ntfy.sh) app, then
  `mypi settings ntfy-topic your-topic` and `mypi notify test`. A short summary comes daily at 8:00.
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
