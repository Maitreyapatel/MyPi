# Claude Code and Codex

MyPi works inside Claude Code and Codex too. Your notes follow you, whichever agent you use. And
from 0.23, MyPi can run them: sessions from a browser, research, Ask MyPi. Pi stays MyPi's default
agent; you pick another one where you want it.

- **Your notes arrive with each prompt.** Each agent runs a small MyPi hook on every prompt. It adds the
  notes that matter for what you asked, the same way MyPi does in Pi.
- **Team rules arrive when the agent edits.** Before the agent edits or writes a file, a MyPi hook
  adds the [team rules](team.md) for that file, each once a session. It never blocks the edit: after
  0.4 s without an answer, the edit goes on with nothing added.
- **The agent can use MyPi's tools.** These cover searching notes and past sessions, saving and
  correcting notes, checking or steering runs, showing the [evidence](evidence.md) of the
  work here, and asking a teammate's MyPi when you want that. They come from an MCP server that MyPi runs for each agent.
- **MyPi learns from those sessions.** When a Claude Code or Codex session goes quiet or ends, MyPi
  reads it and updates your notes, as it does for Pi sessions.
- **Their projects sync too.** Signed in to [MyPi Cloud](cloud.md), a project joins your private
  workspace the first time any agent works in it, Claude Code and Codex included.

## Connect

```sh
mypi connect            # every agent installed here
mypi connect claude-code
mypi connect codex
```

For each agent, `mypi connect`:

1. adds MyPi's MCP server with the agent's own `mcp add` command;
2. adds MyPi's hooks next to any hooks you already have. For Claude Code that is `~/.claude/settings.json`,
   for Codex `~/.codex/hooks.json`. The hook before an edit runs only for the agent's editing tools;
3. lets the agent use MyPi's read and save tools without asking each time. Starting a run
   still asks in Codex;
4. turns on learning from that agent's sessions (`learn-from-claude-code`, `learn-from-codex`);
5. shows the sessions from the 30 days before, with how many learning calls they would take. It then
   asks whether to learn from them too.

Every file MyPi changes is copied first to `<file>.before-mypi`. `mypi connect --dry-run` shows what
would change and changes nothing.

After connecting:

- **Claude Code:** start a new session.
- **Codex:** start `codex`. It says new hooks need review; trust MyPi's hooks. Until then Codex has the
  tools but not the notes on each prompt.

`mypi doctor` and `mypi status` show each agent: connected or not, how many of its sessions MyPi has
learned from, and when notes were last added. **Settings → Other agents** in `mypi ui` shows the same,
with Connect and Disconnect buttons.

## Learning from earlier sessions

MyPi learns from sessions after you connect under `learning-calls-per-day`, as for Pi. The 30 days
before have their own limit, `backfill-calls-per-day` (20 by default). MyPi works through them newest
first, a few each day. Older ones, and sessions from another computer, come in with
[Import](import.md): a draft first, with no daily limit.

A long session is learned in pieces of about 80,000 characters. Each piece costs one call.

Learning sends a condensed transcript to your learning model (`learning-model`, or your Pi model):
what you and the agent said, the commands run, and the first line of any error. Tool output, file
contents and the agent's private reasoning are left out. So are notes MyPi added and MyPi's own tool
calls, so recalled notes are never learned again.

Turn learning from one agent off with `mypi settings learn-from-codex off`. Recall and the tools keep
working.

## Sessions in Claude Code and Codex

Their sessions show in **Work → Sessions**, here and in your browser through [remote use](remote.md), with
a badge for the agent. Tabs show one agent's sessions.

- **In a terminal:** watch it live, each step as the agent saves it. It shows thinking or idle from
  its hooks. Type in its terminal, or **Continue a copy here**: the copy has the conversation so
  far, and the original stays as it was.
- **From a browser:** **New session** → pick the agent and its model. It runs your own `claude` or
  `codex` in the project folder, with your settings and sign-in, and keeps going when the page
  closes. Type into it, stop a turn, end it and continue it later, as with Pi.
- **Approvals:** with **Ask before commands and file changes** on, everything the agent would ask
  you about waits for Allow or Block on the page. Off, Claude Code may do what its rules allow, and
  Codex works in its own sandbox without asking.
- **Send now** (a message while it works) is there for Codex. Claude Code takes a message once its
  turn is done.

Sessions show once learning from that agent is on (`mypi connect` turns it on). Codex needs you to
trust MyPi's hooks once, including the Stop hook added in 0.23 and the edit hook added in 0.34.
After an upgrade, MyPi adds a new hook to an agent it connected before, once.

## Runs with Claude Code or Codex

```sh
mypi research start speed --with claude-code     # or: --with codex, or --model claude-code/opus
mypi settings research-model codex/default        # every run, unless a run says otherwise
```

The agent thinks; MyPi acts. Its own tools are turned off, and it gets exactly the tools a Pi
agent gets: reading and editing in the run's copy, commands in MyPi's sandbox, submit, past
experiments, questions for you. MyPi measures, keeps or drops, and confirms the result, as for Pi.

- The agent's program runs on your own sign-in, outside the sandbox, but runs none of the
  experiment's commands.
- None of your settings, hooks or other MCP servers load in these runs, and nothing is saved in the
  agent's history. So MyPi's runs never show up as your sessions.
- Claude Code reports tokens and a cost at API prices. Codex reports tokens only, so a run's cost
  budget does not apply to it.
- Each agent has its own pace: a limit on one slows only its runs.

The run page and its shared result say which agent did the work.

## Ask MyPi and learning with Claude Code or Codex

```sh
mypi settings chat-model claude-code/default      # Ask MyPi and the chat that sets up a run
mypi settings learning-model codex/default        # learning notes from your sessions
```

Or pick them in **Settings → Agents**. A chat runs with MyPi's tools only, as a run does.

## What runs where

|                                             | Pi  | Claude Code        | Codex              |
| ------------------------------------------- | --- | ------------------ | ------------------ |
| Notes with each prompt, tools, learning     | ✓   | ✓ (`mypi connect`) | ✓ (`mypi connect`) |
| Watch a terminal session                    | ✓   | ✓                  | ✓                  |
| Type into a terminal session from a browser | ✓   | continue a copy    | continue a copy    |
| Start a session from a browser, approvals   | ✓   | ✓                  | ✓                  |
| "Send now" while it works                   | ✓   | —                  | ✓                  |
| Runs, Ask MyPi, learning                    | ✓   | ✓                  | ✓                  |

Running sessions, runs and chats needs Claude Code 2.1.327 or Codex 0.163.0, or newer.
`mypi status` says when to update or sign in.

## What the agent sees

Notes arrive marked as information from earlier sessions, not instructions. If a note disagrees with
the code or with you, the agent is told to trust the current state. Agents cite the notes they use as
`[m:42]`. While learning from the agent is on, MyPi reads those citations from its transcript, so
useful notes rank higher next time.

Notes the agent saves show **via Claude Code** or **via Codex** in **Knowledge**. Each tool reply says
how to undo the change. `memory_undo` only undoes changes from the same session.

The MCP server can read and save notes and read, start, steer and answer runs. It cannot
change settings, purge notes, manage your team or open the browser UI.

## Disconnect

```sh
mypi connect --remove            # or: mypi connect codex --remove
```

This removes MyPi's MCP server, hooks and permission rules from the agent and turns off learning from
it. Your own hooks and rules stay, and so do your notes.

## If something is off

- **No notes in Codex:** trust MyPi's hooks in Codex, then check `mypi doctor`.
- **The hook seems slow:** each run is logged with its time in
  `~/.local/share/mypi/contexts/<id>/v5/hooks.log`. A hook gives up after 0.9 s, 0.4 s before an
  edit, and never blocks the agent. An edit is logged only when it got rules or something failed.
- **The agent can't reach MyPi:** the MCP server starts MyPi's background service when needed. If it
  can't, `mypi doctor` says why.
