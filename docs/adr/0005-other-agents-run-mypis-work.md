# ADR 0005: Claude Code and Codex run MyPi's work

Status: accepted (0.23.0). Adds to ADR 0003 (sessions from anywhere).

## Context

From 0.12, MyPi worked inside Claude Code and Codex: notes with each prompt (hooks), its tools
(an MCP server), and learning from their transcripts. Everything MyPi itself runs or shows was
Pi only: the Sessions page, sessions from a browser, research agents, Ask MyPi, and one-shot calls
for learning. Someone with only Claude Code or Codex could not use research or Ask MyPi at all.

The owner asked for every part of MyPi to work with them, with Pi staying the default. The hard
part is research: its rule is that experiments are isolated (AGENTS.md). Pi runs the model in
MyPi's process and only commands in the sandbox. Claude Code and Codex run their own commands and
hold their own sign-ins in the same process.

Checked against Claude Code 2.1.327 and Codex 0.163.0, with recorded samples in
`tests/fixtures/agents/`.

## Decisions

1. **One adapter per agent** (`packages/harness`). It asks each program what it can do here
   (version, sign-in), and drives it: Claude Code over `claude -p` with stream-json both ways and
   its control requests; Codex over `codex app-server`. MyPi runs the person's installed program.
   It never reads or holds their sign-in, and ships no Anthropic or OpenAI package.
2. **A model reference picks the agent:** `claude-code/opus`, `codex/default`. It fits every
   existing model setting and the new-session form, so no new setting is needed. Pi is the default
   everywhere.
3. **For MyPi's own runs (research, chats, one-shot answers), the agent thinks and MyPi acts.**
   - The agent's own tools are off. It gets exactly the tool definitions Pi gets. They are served
     over MCP by a bridge on a 0600 Unix socket, and run in MyPi's process. Every read, edit and
     command keeps MyPi's confinement and bubblewrap sandbox.
   - The program runs in an empty folder, outside the sandbox, with its sign-in, but runs none of
     the experiment's commands.
   - **Claude Code:** `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` and no saved
     session. Its tool list must hold only MyPi's tools, or MyPi stops it before its first call.
   - **Codex:** every feature that is on is turned off, except a short list known to add no tool
     of its own. New versions add features, so this is an allowlist. Its code runner stays,
     because it is how Codex reaches MCP tools. That runner was probed: no files, processes or
     network. Codex also gets a read-only sandbox, no approvals, an ephemeral thread and only
     MyPi's MCP server.
   - None of the person's hooks, settings or other MCP servers load. Nothing is saved in the
     agent's history, so these runs are never listed or learned as the person's sessions.
   - MyPi's own hooks and tools stay out when `MYPI_HARNESS` is set. Variables of a Claude Code
     session MyPi itself runs in are not passed on.
4. **The research loop does not change.** The runner is a drop-in for Pi's, with the same
   options and result. What Pi's loop did is mapped onto it:
   - a submit closes the bridge, so later calls are refused;
   - notes ride on the next tool result, or start the next turn;
   - quiet, nudge, time and call limits work the same;
   - provider limits are read from their wording, and each agent has its own pace;
   - transcripts are written in Pi's format.
5. **Sessions from a browser:** MyPi's session host runs the agent and speaks for it on the live
   channel. No MyPi extension runs inside these programs.
   - **Approvals:** the agent's own permission prompts go to the page's Allow and Block, by hash.
     With approvals off, Claude Code is allowed at once (its deny rules still apply), and Codex
     works in its workspace sandbox.
   - **Continuing:** continuing a session that may still be open in a terminal makes a labelled
     copy (`--fork-session`, `thread/fork`), so two programs never write one file.
6. **Sessions in a terminal** are live from their hooks: a new `Stop` hook, and the transcript's
   path. The background service registers each one through an in-process channel and follows the
   transcript while it is watched. They can be watched, never typed into.
7. **Their transcripts are the record,** read in their own formats. Unknown lines are skipped,
   never fatal. A session's file is read only from that agent's own folder.

## What it does not protect against

- **The agent's program is trusted with its own sign-in,** and with the prompts and tool results
  MyPi sends it. A compromised `claude` or `codex` binary is out of scope, as a compromised `pi`
  would be.
- **Codex's code runner is trusted to be bare.** It was probed for 0.163.0. A Codex version above
  the tested one runs with the same allowlist, and new features stay off, but the runner itself is
  Codex's.
- **A browser session runs as the person, with their settings.** It is their own session, as in a
  terminal, so it is not sandboxed by MyPi. Approvals guard against the agent, as in ADR 0003.

## Consequences

- `SessionView` and `LiveHello` gain `agent` and `can`, and `sessions/models` gains `agents`. All
  of these are additive: older pages keep working and see the new models in their one list.
- Run records gain `agent`, sent only to servers that offer `run-agent`. A server from before 0.23
  would refuse the whole record.
- The memory gains `tasks.model`, an additive step. 0.22 still opens it.
- Each agent's floor is the version its samples come from. Memory works with any version.
