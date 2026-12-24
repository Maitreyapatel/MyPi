# MyPi

**A unified harness for teams: memory and autoresearch for each person, and for the team together.**

People on a team usually build their own set-up for working with AI: their own prompts, notes, rules and
experiments. MyPi gives the team one. It runs on each person's computer, beside Claude Code, Codex or
[Pi](https://github.com/earendil-works/pi).

|                  | For each person                                                                                 | For the team                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **Memory**       | Notes from your sessions: how you work, what you decided, commands. Notes about you are private | Decisions, rules, and what was tried. Everyone starts from them             |
| **Autoresearch** | Give a goal: a number, a check or a question. MyPi tries ideas and measures each one            | Results and dead ends are shared, so the next person starts from them       |
| **Your MyPi**    | It answers teammates for you, and takes on work you approve                                     | People get answers and help across projects, without waiting for each other |

[Install](#install) · [Set up a team](#set-up-a-team) · [Use it alone](#use-it-alone) ·
[Where your data is](#where-your-data-is) · [Limits](#limits) · [What comes next](#what-comes-next) ·
[Guides](#guides)

## How a team uses it

Ann works on the web page. Ben works on the api. They are in one team, in different projects.

1. **Ann asks Ben's MyPi** how often an upload is retried. It answers, and shows the note it used. A
   question it cannot answer goes to Ben, with a draft that only he sees.

   <picture>
     <source media="(prefers-color-scheme: dark)" srcset="docs/images/ask-dark.png" />
     <img
       src="docs/images/ask-light.png"
       width="600"
       alt="A thread in MyPi: Ann asked Ben's MyPi how often the api retries an upload. The answer shows the note it comes from."
     />
   </picture>

2. **Ann requests a change** in the api. Ben's MyPi writes a plan, with a command that fails today and must
   pass in the end. Ben reads the plan, changes it if he wants, and starts it.

   <picture>
     <source media="(prefers-color-scheme: dark)" srcset="docs/images/plan-dark.png" />
     <img
       src="docs/images/plan-light.png"
       width="600"
       alt="Ann's request, and the plan that Ben's MyPi wrote for him: what works when it is done, and the command that checks it."
     />
   </picture>

3. **The work runs on Ben's computer,** in a copy of the project. When the check passes, Ben opens the pull
   request. A card on it says what was checked, what else was tried, and what was not checked.
4. **Ben writes `/mypi rule …`** in a review. From then on every teammate's agent gets that rule when it is
   about to edit the files the rule is for.

New people start from the project's shared notes, and from what earlier runs tried.

## Install

You need Linux x64, or a Mac with Apple silicon on macOS 13.5 or newer, and git.

```sh
curl -fsSL https://mypi.orqira.dev/install.sh | sh
mypi doctor
```

The script checks the download, creates `~/.local/bin/mypi` and runs nothing as root. MyPi uses the agent you
are signed in to: Claude Code, Codex, or Pi, which comes with it. `mypi connect` adds MyPi's memory to Claude
Code and Codex. More in [install](docs/user/install.md).

## Set up a team

A team needs a server. There are two: MyPi Cloud, which we run, and a server you run yourself. Both are in
beta. [Ask for access](https://cloud.orqira.dev/early-access) to either one.

```sh
mypi login                               # one person makes the team
mypi team create "My team"
cd your-project
mypi team share --team "My team"         # shows which notes would go, then asks
mypi team invite                         # one link for each teammate

mypi team join LINK                      # each teammate
```

Your MyPi is off until you turn it on: run `mypi ui`, open **People**, then **You: Your MyPi**. Then a
teammate can ask it:

```sh
mypi team ask Ben "How often is an upload retried?"
mypi team request Ben "Add a retry route for failed uploads"
```

More in [Teams](docs/user/team.md).

## Use it alone

Memory and autoresearch need no account and no team.

```sh
cd your-project
mypi try
```

`mypi try` looks for goals it can measure in your repository, such as test time or a benchmark, and starts a
small run on the one you pick. The run ends with a change on its own branch, or says that nothing helped. More
in [Get started](docs/user/get-started.md) and [Research runs](docs/user/research.md).

## Where your data is

| What                                 | Where                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| Code, conversations, model keys      | On your computer. They are never stored on a server.                                |
| Notes about you, session summaries   | On your computers, and in your private workspace when you sign in. Never in a team. |
| Project notes, results of runs       | With the team, for projects you share. A note with a secret is blocked.             |
| A question to a teammate, the answer | Only the two of you see it.                                                         |

- Your MyPi can use a note about you for a teammate only when you send that answer, or where you allowed it.
- Whoever runs the server can read what it stores.
- Agents call their models with your own sign-in.

More in [SECURITY.md](SECURITY.md).

## Limits

- MyPi is in beta. Releases can change things; the [changelog](CHANGELOG.md) lists them.
- Your computer has to be on for your MyPi to answer. Until then a question waits.
- On a Mac, the work of agents runs without a sandbox.
- Intel Macs and Windows are not supported.

## What comes next

These do not work yet:

- **A board for the team.** Every piece of work is a goal with a check, and moves when the check passes.
- **A heads-up** when two people are about to change the same files.
- **Goals the team keeps,** such as "tests under 5 minutes". MyPi watches them, and works on a fix overnight.
- **More tools:** Cursor, Copilot and Gemini.

## Guides

- **Start:** [welcome](docs/user/welcome.md), [get started](docs/user/get-started.md),
  [install](docs/user/install.md), [all commands](docs/user/commands.md),
  [troubleshooting](docs/user/troubleshooting.md)
- **Use:** [teams](docs/user/team.md), [knowledge](docs/user/memory.md),
  [research runs](docs/user/research.md), [evidence](docs/user/evidence.md),
  [Claude Code and Codex](docs/user/other-agents.md), [MyPi Cloud](docs/user/cloud.md)
- **Develop:** [architecture](docs/dev/architecture.md), [rules for changes](AGENTS.md),
  [decisions](docs/adr/), [contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). MyPi builds on Pi (`@earendil-works/pi-coding-agent`), which is also MIT licensed. The server is
a separate product and is not in this repository.
