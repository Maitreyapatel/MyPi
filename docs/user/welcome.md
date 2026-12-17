# Welcome to MyPi

MyPi is the Pi coding agent with a memory and a team of agents for runs. It does three things:

- **It remembers what your coding agent learns.** Conventions, decisions, lessons and useful
  commands from one session come back in the next, in every repository you work in.
- **It runs experiments while you sleep.** Give it a goal and a number to improve. Agents try
  changes in private copies of your repository, and MyPi keeps only the ones that measurably help.
- **It shares what a project needs with your team.** Project notes and the results of runs reach
  your teammates' agents. Notes about you and your session summaries never reach a team.

MyPi works without an account. Signing in to MyPi Cloud adds your notes on every computer, a web
dashboard and teams.

## Where things are

| You want to                                        | Go to                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Work with the coding agent                         | `mypi` in a terminal, inside your repository. Or Claude Code and Codex after `mypi connect` |
| See what needs you, and what ran                   | `mypi ui` → **Today**                                                                       |
| See, correct or forget what MyPi remembers         | `mypi ui` → **Knowledge**, or `/memory` inside a session                                    |
| Start or watch a run, or see your sessions         | `mypi ui` → **Work**, or `mypi research setup "goal"` in a repository                       |
| See one project: its work, notes and settings      | `mypi ui` → the project, under **Projects**                                                 |
| Answer a question a run asks                       | `mypi ui` → **Today**, or a phone alert ([get started](get-started.md))                     |
| See synced notes and results, and work with a team | The cloud dashboard: [cloud.orqira.dev/app](https://cloud.orqira.dev/app)                   |
| Read these guides                                  | [cloud.orqira.dev/docs](https://cloud.orqira.dev/docs), or `mypi ui` → **Help**             |

## Where your data is

| What                                                   | Where                                                            |
| ------------------------------------------------------ | ---------------------------------------------------------------- |
| Your notes, about you and about each project           | Your computer                                                    |
| Your conversations with coding agents, and the archive | Your computer only                                               |
| Runs: reports, charts, agents' logs, patches           | Your computer, and a result branch in your repository            |
| Your notes and session summaries, once you sign in     | Also in your private workspace in MyPi Cloud, which only you see |
| Project notes and run results of shared projects       | Also in the team you share the project with                      |
| The progress of a run at work, once signed in          | MyPi Cloud shows it while the run works, then removes it         |

Your conversations, your source code, your model logins and notes with a key or token never leave
your computer. Notes about you and your summaries never reach a team. A run's report can quote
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

1. **Install:** `curl -fsSL https://cloud.orqira.dev/install.sh | sh`, then `mypi doctor`.
2. **Start:** in a repository, run `mypi`. The first start asks once: sign in to MyPi Cloud, or stay
   local. Then type `/login` to connect a model.
3. **Work as usual.** When a session goes quiet, MyPi saves what is worth remembering. The next
   session starts with it.
4. **Look:** `mypi ui` shows the notes. Correct anything that is wrong.
5. **A run:** `mypi research setup "make the tests faster"` in a repository, or **Work → New run**.
6. **Signed in?** The dashboard shows the project and its notes. Working with others is
   optional: create a team there and invite someone when you want to.

[Get started](get-started.md) walks through each step.

## If someone sent you an invite link

1. Open the link in your browser and create your account. You join their team or project.
2. Install MyPi: step 1 above.
3. Sign this computer in: `mypi login`. Then work in the shared repository with `mypi`.

Or, with MyPi already installed, run `mypi team join LINK`. It opens the same page and signs this
computer in.

## Words

| Word              | Meaning                                                                              |
| ----------------- | ------------------------------------------------------------------------------------ |
| Note              | One thing MyPi remembers about you or about a project                                |
| Project           | A git repository or a folder. Clones of the same repository share notes              |
| Run               | One job that tries to improve a number in one repository, with its own result branch |
| Dashboard         | The web pages of MyPi Cloud. `mypi ui` is the same idea on your own computer         |
| Private workspace | Your space in MyPi Cloud. Projects you work in sync there; only you see them         |
| Team              | A shared workspace. Everyone in it sees its projects                                 |

More words: [get started](get-started.md#words-used-in-these-guides).
