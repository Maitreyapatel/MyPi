# MyPi

**One harness for the whole team: memory and autoresearch for you, and for everyone you work with.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/harness-dark.png" />
  <img
    src="docs/images/harness-light.png"
    width="600"
    alt="Frontend, backend, data, design and research share one harness around the agents they use. Memory: what you know, and what the team knows. Autoresearch: ideas tried and measured, for a goal you set. A bot for each person answers teammates and takes on work. It works with Claude Code, Codex and Pi. Cursor, Copilot and Gemini come later."
  />
</picture>

MyPi runs on each person's computer, beside Claude Code, Codex or
[Pi](https://github.com/earendil-works/pi). [See it at work](https://mypi.orqira.dev/#film): 53 seconds, no sound.

## Key features

- **Personal memory.** Remembers how you work, in Claude Code, Codex and Pi. No teammate sees it.
- **Team memory.** Decisions, rules and past attempts, ready for everyone.
- **Autoresearch.** Set a goal. MyPi has ideas tried in private copies, measures each one, and keeps what helps.
- **Your MyPi.** A bot of your own. It answers teammates, and takes on work you approve.
- **Team board.** Goals with a check. Work moves when its check passes, and nobody drags a card.
- **Heads-up.** Your agent hears when a teammate's agent changed the same file. Off until you say yes, and on MyPi
  Cloud from January 13, 2027.
- **Evidence on pull requests.** What was checked, and what was not.
- **Rules said once.** Write `/mypi rule …` in a GitHub review, and it reaches the whole team.

Not built yet: **team goals** that MyPi keeps true.

## Use cases

| You want to                                 | Use                                              |
| ------------------------------------------- | ------------------------------------------------ |
| Speed up slow tests, or move another number | `mypi try`                                       |
| Bring in a new teammate                     | `mypi team invite --team NAME`                   |
| See who works on what, and take something   | `mypi board`                                     |
| Get an answer from a teammate's MyPi        | `mypi team ask NAME "…"`                         |
| Get a change made in a teammate's project   | `mypi team request NAME "…"`                     |
| See what was checked before you review      | The card on the pull request, or `mypi evidence` |
| Have your memory in Claude Code and Codex   | `mypi connect`                                   |
| Have your memory on another computer        | `mypi login`                                     |
| Let teammates ask your MyPi                 | `mypi team agent on`                             |

## Start

1. **Create your account** on [MyPi Cloud](https://cloud.orqira.dev). It is free during the beta, for one person
   or a team of up to 10.
2. **Install MyPi** on Linux x64, or on a Mac with Apple silicon (macOS 13.5 or newer), and sign in:

   ```sh
   curl -fsSL https://mypi.orqira.dev/install.sh | sh
   mypi login
   ```

3. **Invite your team,** or work on your own first:

   ```sh
   mypi team create "My team"
   mypi team invite --team "My team"    # one link for each teammate
   ```

4. **Each of you lets teammates ask.** Your MyPi answers from your notes in the projects you share:

   ```sh
   cd your-project
   mypi remember "Staging runs on port 4310"    # what they would ask you
   mypi team share --team "My team"             # shows which notes go, then asks
   mypi team agent on
   ```

**Your own server?** [MyPi Team](https://github.com/Maitreyapatel/MyPi-team) is free for up to 10 people, and its code is public.

**More than 10 people?** [Reach out to us](https://cloud.orqira.dev/contact).

Memory and autoresearch also work on one computer without an account: install, then run `mypi try` in a project.
More in [Get started](docs/user/get-started.md), [Teams](docs/user/team.md), [MyPi at work](docs/user/at-work.md) and
[Install by hand](docs/user/install.md).

## Where your data is

| What                               | Where                                                             |
| ---------------------------------- | ----------------------------------------------------------------- |
| Code, conversations, model keys    | On your computer                                                  |
| Notes about you, session summaries | On your computers, and in your private workspace when you sign in |
| Project notes, results of runs     | With your team, for projects you share                            |
| A question to a teammate           | Between the two of you                                            |

- Notes about you never go to a team. Your MyPi can use one to answer a teammate only when you send that
  answer, or where you allowed it.
- Whoever runs the server can read what it stores. More in [SECURITY.md](SECURITY.md).

## Limits

- MyPi is in beta. The [changelog](CHANGELOG.md) lists what changes.
- MyPi has to run on your computer to answer teammates. Until then a question waits.
- On a Mac, runs have no sandbox. Intel Macs and Windows are not supported.

## Guides

[Welcome](docs/user/welcome.md) · [Teams](docs/user/team.md) · [Knowledge](docs/user/memory.md) ·
[Research runs](docs/user/research.md) · [Evidence](docs/user/evidence.md) ·
[Claude Code and Codex](docs/user/other-agents.md) · [MyPi Cloud](docs/user/cloud.md) ·
[All commands](docs/user/commands.md) · [Troubleshooting](docs/user/troubleshooting.md)

For developers: [architecture](docs/dev/architecture.md) · [rules for changes](AGENTS.md) ·
[decisions](docs/adr/) · [contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). MyPi builds on Pi (`@earendil-works/pi-coding-agent`), which is also MIT licensed. The server has
[a repository](https://github.com/Maitreyapatel/MyPi-team) and a license of its own.
