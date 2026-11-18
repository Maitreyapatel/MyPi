# Get started

This guide takes you from nothing to a chat that remembers your project, a look at what MyPi
learned, and a first research run. It takes about fifteen minutes; the research run then works on
its own. New to MyPi? [Welcome](welcome.md) explains what it is and where things are.

## 1. Before you start

- **Linux x64** with **git**. macOS is experimental and untested on real hardware; see
  [install](install.md#macos-experimental).
- **Node 24.22 or newer.** Check with `node --version`. If you need it: `nvm install 24` (with
  [nvm](https://github.com/nvm-sh/nvm)) or the Linux download from [nodejs.org](https://nodejs.org),
  which also includes npm.
- **Optional, on Linux:** bubblewrap, so experiments run in a sandbox: `sudo apt install bubblewrap`.
- **A model login:** a ChatGPT subscription, or an API key for another provider.

## 2. Install

```sh
curl -fsSL https://cloud.orqira.dev/install.sh | sh
```

The installer checks the download, finds Node 24 and creates `~/.local/bin/mypi`. More options:
[install](install.md).

## 3. Check the install

```sh
mypi doctor
```

Each line is ✓ (fine), ✗ (needs fixing, with the fix below it) or ○ (optional). Right after
installing, "Model login" is ✗; the next step fixes it.

## 4. Connect a model

```sh
cd your-project
mypi
```

The first `mypi` asks once whether to sign in to MyPi Cloud or stay local. Signing in keeps your
project notes on all your computers and adds a web dashboard; staying local sends nothing. You can
sign in later with `mypi login`.

It then creates your memory in `~/MyPi/Personal` and opens Pi. Type `/login` and pick
**OpenAI → Sign in with ChatGPT**; a browser window opens. On a machine without a browser, open the
link it prints on another computer and paste the address you are sent back to.

MyPi then uses **gpt-6.1-sol** with high thinking unless you choose another model with `/model`.
To use an API key instead, set it in your shell (for example `OPENAI_API_KEY`) before starting
`mypi`, or choose that provider in `/login`.

Your login is stored in Pi's own folder (`~/.pi/agent`), which plain `pi` uses too. See
[Pi packages and settings](packages-and-settings.md).

## 5. Your first chat

Ask something about the project, as you would in Pi. MyPi works in the background:

- The status line shows `🧠 3 recalled · 1 saved`: how many notes were added to your message and
  how many MyPi saved.
- A collapsed `Recalled 3: …` line under your message lists the notes used. Expand it to read them.
- When you start a new session in the same folder, MyPi says where you left off.
- After a session goes quiet for two minutes, MyPi asks your model what is worth remembering:
  conventions, decisions, lessons, useful commands. That is one model call per session.

Tell it things directly too: `/remember we deploy with fly, never on Fridays`.

## 6. See and fix what MyPi remembers

- `/memory` shows what was recalled for your last message. Pick a note to correct it ("Wrong"),
  forget it or pin it.
- `/forget 2` forgets the second recalled note.
- In a terminal: `mypi recall "deploy"` searches, `mypi memory list` lists, and
  `mypi memory undo` takes back the last change.

Everything MyPi changes on its own shows in `mypi memory journal`, and each change can be undone.
More: [memory](memory.md).

## 7. The browser view

```sh
mypi ui
```

It opens in your browser and prints an address you can bookmark; it keeps working while MyPi runs.

- **Home:** a Get started checklist (it ticks off on its own), what changed since your last visit,
  and a daily summary.
- **Memories:** your notes by project and topic, with short summaries that cite the notes. Search,
  correct, pin, forget, merge and rename; **History** undoes any change.
- **Research:** your runs, live.
- **Ask MyPi** (`Ctrl K`, the panel on the right): questions about your notes and runs, with
  charts. It opens pages for you, and changes it makes can be undone. See [assistant](assistant.md).
- **Help:** these guides.

Signed in to MyPi Cloud? Its dashboard, [cloud.orqira.dev/app](https://cloud.orqira.dev/app), shows the repositories that
sync, their project notes and research results, and your teams, from any browser. Notes about you
are only on your computer.

To use this computer from the dashboard too, from any browser: `mypi remote on`, then pair the
browser. `mypi ui` then opens the dashboard. See [remote use](remote.md).

## 8. Your first research run

MyPi can work on a goal while you do something else: agents try changes in private copies of your
repo and MyPi keeps only the ones that improve a number you care about.

In the browser: **Research → + New research**, pick the repository, then **Talk it through**.
Describe the goal ("make the test suite faster"). An agent looks at the repo, finds or writes a
command that prints the number, runs it once, asks you about anything unclear and shows the plan
as a **Start** card. Press **Start**. The same chat continues with the run's lead, so you can ask
"what has worked so far?" at any time.

From a terminal, in the repo:

```sh
mypi research setup "make the test suite faster"
```

The agent writes the spec with you and starts the run when you agree. Then:

```sh
mypi research status
```

When the run ends you get the result on its own git branch and a report that says whether the gain
is real: MyPi measures the noise first and checks the result again at the end. More:
[research](research.md).

## 9. Alerts on your phone (optional)

Runs ask questions now and then, and finish while you are away. To get alerts on your phone:

1. Install the free [ntfy](https://ntfy.sh) app and subscribe to a topic name that only you know.
2. In the browser, open **Settings → Notifications**, enter the same topic and press
   **Send a test**. Or in a terminal: `mypi settings ntfy-topic your-topic`, then `mypi notify test`.

You also get a short daily summary at 8:00 (change it with `mypi settings summary-hour 7`).

## 10. Working with a team (optional)

- **Start a team:** signed in, open Teams in the dashboard and choose "New team" (or run
  `mypi team create NAME`). In the repository, `mypi team share --team NAME` moves it into the
  team. Invite people from the team's Invites tab.
- **Join a team:** open the invite link you were sent and create your account, then run
  `mypi login` on your computer. With MyPi installed, `mypi team join LINK` does both.

Project notes then reach your teammates (never notes about you), and their notes are recalled in
your sessions with their name. See [Teams](team.md) and [MyPi Cloud](cloud.md).

## 11. Optional extras

- **Claude Code or Codex too:** `mypi connect` brings your notes and MyPi's tools into them, and MyPi
  learns from those sessions. See [Claude Code and Codex](other-agents.md).
- **Search by meaning:** `mypi memory install-search` downloads a small local model (about 90 MB).
- **Pi packages:** `mypi install npm:some-package` installs a Pi extension, skill or theme. See
  [Pi packages and settings](packages-and-settings.md).
- **Every command:** `mypi help all`, or [all commands](commands.md).

## Words used in these guides

| Word                     | Meaning                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------- |
| Note                     | One thing MyPi remembers: a preference, convention, decision, lesson, fact, command |
| Project                  | A git repository; clones and worktrees of the same repo share notes                 |
| Topic                    | A group of related notes inside a project, made by MyPi                             |
| Recall                   | Adding the relevant notes to your message                                           |
| Learning                 | MyPi reading a finished session and saving notes from it                            |
| Memory folder            | Where your notes live (`~/MyPi/Personal`)                                           |
| Pi folder                | Pi's own folder for logins, models and packages (`~/.pi/agent`), shared with `pi`   |
| Run                      | One research job on one repo, with its own result branch                            |
| Spec                     | The run's plan: goal, metric command, which files may change, budget                |
| Metric                   | The command that prints the number MyPi tries to improve                            |
| Agent                    | A model session that makes one change and submits it                                |
| Lead                     | The agent that plans a run, reads results and talks with you                        |
| Mode                     | How much a run waits for you: Ask, Auto or Full auto                                |
| Background service       | The small MyPi process that keeps memory and runs going; it starts on its own       |
| Memory (another context) | Most people have one; `--context NAME` picks another                                |
| Team project             | A repository your team shares; its project notes reach your teammates               |
