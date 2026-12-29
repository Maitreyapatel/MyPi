# Welcome to MyPi

MyPi is one harness for the whole team: memory and autoresearch for you, and for everyone you work with. It
runs on your computer, beside the agent you already use: Claude Code, Codex, or Pi, which comes with it.

- **Memory.** MyPi remembers how you work and what a project decided. The notes that fit come with every
  prompt, in every agent and on all your computers. Notes about you never go to a team. More in
  [Knowledge](memory.md).
- **Autoresearch.** You set a goal: a number to move, a check to pass, or a question. Agents try changes in
  private copies of your repository. MyPi measures every change, keeps only what beats the noise, and
  remembers what failed. More in [Research runs](research.md).
- **Your MyPi.** Each person in a team has one. It answers teammates, and takes on work you approve. It is off
  until you turn it on, and you choose [what it may use](team.md#your-mypi-and-your-teammates).
- **Your team.** Everyone starts from the same decisions, rules and past attempts. A rule said once in a review
  reaches everyone, and a pull request says what was checked. More in [Teams](team.md).

**Start on [MyPi Cloud](https://cloud.orqira.dev):** create your account, install MyPi, and run `mypi login`. It is
free during the beta, for one person or a team of up to 10. Memory and autoresearch also work on one computer
without an account. [Get started](get-started.md) has the steps.

## Where things are

| You want to                                        | Go to                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Start a first run                                  | `mypi try` in a repository. Or `mypi ui` → **Find a goal for me** on Today, which opens `#/start` |
| See what needs you, what runs and what changed     | `mypi ui` → **Today** ([Today](today.md))                                                         |
| Start or watch a run, or see your sessions         | `mypi ui` → **Work**, or `mypi research setup "goal"` in a repository                             |
| See what your team wants to get done, and take it  | `mypi ui` → **Work** → **Board**, or `mypi board` ([The board](board.md))                         |
| See what was tried, and your notes                 | `mypi ui` → **Knowledge**                                                                         |
| Correct or forget what MyPi remembers              | `mypi ui` → **Knowledge**, or `/memory` inside a session                                          |
| Work with the coding agent                         | `mypi` in a terminal, inside your repository. Or Claude Code and Codex after `mypi connect`       |
| See one project: its work, notes and settings      | `mypi ui` → the project, under **Projects**                                                       |
| Answer a question a run asks                       | `mypi ui` → **Today**, or a phone alert ([get started](get-started.md))                           |
| See synced notes and results, and work with a team | The cloud dashboard: [cloud.orqira.dev/app](https://cloud.orqira.dev/app)                         |
| Read these guides                                  | [cloud.orqira.dev/docs](https://cloud.orqira.dev/docs), or `mypi ui` → **Help**                   |

## Where your data is

| What                                                   | Where                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------- |
| Your notes, about you and about each project           | Your computer                                                     |
| Your conversations with coding agents, and the archive | Your computer only                                                |
| Runs: reports, charts, agents' logs, patches           | Your computer, and a result branch in your repository             |
| What was tried: each attempt a run measured            | Your computer, and with the run's results where its project syncs |
| A goal you start from `mypi try` or `#/start`          | Its spec and scripts, in `.mypi/research/` in your repository     |
| Your notes and session summaries, once you sign in     | Also in your private workspace in MyPi Cloud, which only you see  |
| Project notes and run results of shared projects       | Also in the team you share the project with                       |
| The progress of a run at work, once signed in          | MyPi Cloud shows it while the run works, then removes it          |

Your conversations, your source code, your model logins and notes with a key or token never leave
your computer. Notes about you and your summaries never go to a team. Your MyPi can use one to answer a
teammate only when you send that answer, or where you allowed it. A run's report can quote
small pieces of code. [MyPi Cloud](cloud.md) lists exactly what is sent. With
[remote use](remote.md) on, the dashboard reads the rest from your computer while you look, and
keeps none of it.

## Private, or with a team

Everything MyPi does works for one person. Sharing with a team is optional. You choose how far it
goes:

- **Only on your computer.** No account, and nothing goes to MyPi Cloud. Your coding agent still
  talks to your model provider with your own login.
- **Private in MyPi Cloud.** Your notes, notes about you, session summaries and run results
  on all your computers, and in the dashboard at [cloud.orqira.dev](https://cloud.orqira.dev/app).
  They sit in a workspace only you can see. The people who run the server can read it.
- **With a team.** Only when you create or join a team and share a project with it do that
  project's notes and results reach your teammates.

You can use the full private experience and never create or join a team.

## Your first hour

1. **Install:** `curl -fsSL https://mypi.orqira.dev/install.sh | sh`, then `mypi doctor`.
2. **An agent:** sign in to Claude Code (`claude auth login`) or Codex (`codex login`). Or start Pi
   with `mypi` and type `/login` to connect a model. The first start of `mypi` asks once: sign in
   to MyPi Cloud, or stay local.
3. **A first run:** `mypi try` in a repository. It finds goals it can measure, shows their noise,
   and starts a small run of the one you pick. No repository? `mypi try --sample`.
4. **Look:** `mypi ui` → **Today** shows the run at work. When it ends, its page says what next:
   merge the kept change and watch it, or try another goal.
5. **Work as usual.** When a session goes quiet, MyPi saves what is worth remembering. The next
   session starts with it. **Knowledge** shows the notes; correct anything that is wrong.
6. **Signed in?** The dashboard shows the project, its notes and its runs. Working with others is
   optional: create a team there and invite someone when you want to.

[Get started](get-started.md) walks through the first three steps.

## If someone sent you an invite link

1. Open the link in your browser and create your account. You join their team or project.
2. Install MyPi: step 1 above.
3. Sign this computer in with the command that page then shows: `mypi login` for MyPi Cloud, or `mypi team login ADDRESS`
   for a server of your team's own. Then work in the shared repository with `mypi`.
4. Let teammates ask you. In a project of your own, write down what they would ask:
   `mypi remember "Staging runs on port 4310"`. Share it with `mypi team share`, which shows what goes and asks first.
   Then run `mypi team agent on`. More in [Teams](team.md#your-mypi-and-your-teammates).

Or, with MyPi already installed, run `mypi team join LINK`. It opens the same page and signs this
computer in.

## Words

| Word              | Meaning                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| Note              | One thing MyPi remembers about you or about a project                                                 |
| Project           | A git repository or a folder. Clones of the same repository share notes                               |
| Run               | One job of agents on one goal in one repository. Kept changes go on its own result branch             |
| Goal              | What a run works on: a number to move (Improve), a check to pass (Build), or a question (Investigate) |
| Dashboard         | The web pages of MyPi Cloud. `mypi ui` is the same idea on your own computer                          |
| Private workspace | Your space in MyPi Cloud. Projects you work in sync there; only you see them                          |
| Team              | A shared workspace. Everyone in it sees its projects                                                  |

More words: [get started](get-started.md#words-used-in-these-guides).
