# Sessions

Your coding sessions, live: in `mypi ui`, and from any browser you paired for
[remote use](remote.md). You can watch a session as it works, type into it, stop it, and start
new ones that keep running when the page closes. They are Pi's, and from 0.23 also Claude Code's
and Codex's, each with a badge ([what each can do](other-agents.md#sessions-in-claude-code-and-codex)).

## Watch a session

Open **Work → Sessions** (or a project's page, under **Work**). Running sessions come first, the
ones waiting for you at the top; recent ones follow. A session started with `mypi` in a terminal is
listed as soon as it starts. A session that waits for you is also on **Today**, under **Needs you**.

Open one to see its transcript. The reply appears as it is written. Each tool the agent runs is a
line such as `bash: npm test`; open it for the arguments and the output. **Show all** loads a long
output in full.

While someone watches, the terminal's status line says "Watched from the dashboard".

## Type into a session

Write in the box at the bottom.

- When the agent is idle, **Send** starts a turn.
- When it works, **Send now** gives the message after the current step, and **Queue** after this
  turn.
- The terminal shows each message as `From the dashboard (BROWSER): …`. The transcript labels it
  too.
- Text is sent as words. A message that looks like a terminal command (`/research …`, `!ls`) is
  refused unless you choose **Send as text**: commands only run when typed at the terminal.

**Stop** ends what the agent is doing now.

From a paired browser, typing needs a second yes at the computer, because an agent then runs
commands as you, with no sandbox:

```sh
mypi remote sessions on
```

`mypi remote on` asks the same question. `mypi remote sessions off` takes it back; paired browsers
can then only watch. The page on this computer (`mypi ui`) can always type.

## Start a session from a browser

**Work → New session**: pick a project, the agent (Pi, or Claude Code or Codex when they are
installed and signed in) and a model, write a first message, and **Start**.

- It works in the project folder itself, like `mypi` there, and runs commands as you.
- It keeps running when you close the page, and through MyPi updates.
- **End** stops it. After two idle hours with nobody watching, it ends by itself.
- Pi loads a project's own extensions and settings only once you trusted the project in a terminal
  (`/trust`).
- At most 3 run at once, and 20 start each day.

## Continue a session

An ended session shows **Continue**: the same session goes on, from where it was. A session
started from a browser also shows the command to continue it in a terminal:

```sh
cd 'PROJECT' && mypi --session ID
```

A Pi session still open in a terminal cannot be continued from a browser, so that two copies never
write to it at once. Once you leave it there, you can. A session from MyPi before 0.18 can be
continued ten minutes after its last change.

A Claude Code or Codex session that may still be open in a terminal shows **Continue a copy
here**: a copy with the conversation so far goes on in the browser, and the original stays as it
was. In a terminal: `claude --resume ID` or `codex resume ID`.

## Ask before commands and file changes

Turn on **Ask before commands and file changes** for a session (or when you start one). Each tool
that changes something then waits for an answer:

- **Allow** or **Block** in the browser. The computer checks that the browser approves exactly
  what it showed.
- In a terminal session you can answer there too.
- No answer in 10 minutes, a stop, or a lost connection blocks the call and ends the turn.

Approvals guard against the agent doing something you did not mean. They do not guard against
whoever runs the server: see [remote use](remote.md).

## Alerts

**Notify me** sends an alert (desktop, and phone with ntfy) when the session finishes a turn,
stops with an error, or waits for you. Alerts never include the session's text.

## What passes through

From a paired browser, a session's transcript, tool arguments and output (which can include any
file the agent read) pass through the server you are signed in to, on the way to that browser, while you look.
Nothing is stored there. Secrets are masked before they leave the computer: keys, tokens, passwords in links and
`NAME=secret` lines. Masking is best effort: a password written as plain words passes.

Ask MyPi can list your sessions and say what one is doing.
