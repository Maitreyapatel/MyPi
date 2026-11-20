# ADR 0003: Pi sessions from anywhere

Status: accepted (0.18.0).

## Context

Remote use (ADR 0002) shows what MyPi knows: notes, research, Ask MyPi, settings. It did not show
the Pi coding sessions themselves. A session in a terminal was invisible to the background
service: the extension only said when one started and ended. People want to see their sessions
from a phone, watch one work, type into it, stop it, and start new ones that keep running.

Pi 1.3.0 has no way into a running terminal session from outside. Only an extension inside the
Pi process can add a message (`pi.sendUserMessage`). Its RPC mode runs slash commands from
`prompt`, so typed text must never go that way.

## Decisions

1. **A live channel per Pi process.** The MyPi extension opens one two-way connection to the
   background service (`Upgrade: mypi-live` on its socket, NDJSON frames). It says hello, keeps
   its state up to date, and sends what is in progress only while someone watches. "Live" means
   the channel is open. Replies always reach the service that asked, also during a hand-over.
2. **The session file is the truth.** Saved messages are read from Pi's file, a page at a time
   (`sessions/get`), never through a feed. The feed (topic `session`) sends what is in progress
   and the entries after the last one the page has. History and live pass through one converter
   and one mask.
3. **Typed text goes through the extension only,** as words (`sendUserMessage` with `deliverAs`).
   Text that looks like a command is refused unless the person chooses "Send as text". Control
   characters are removed. Each message has an id, so a retry is never delivered twice. The
   terminal shows who sent it.
4. **Typing is its own yes at the computer.** `TrustFile.sessions` is off for everyone until the
   person says yes (`mypi remote on` asks, or `mypi remote sessions on`). No route changes it.
   Watching works in view mode. The page on the computer (`mypi ui`) can always type.
5. **Sessions started from a browser** run on the computer under a session host: a detached
   process in the project folder that runs Pi in RPC mode and survives hand-overs. Limits: 3 at
   once, 20 a day, an idle end after 2 hours with nobody watching. Pi loads a project's own
   extensions only once the person trusted it in a terminal.
6. **Approvals are optional, per session, off by default.** With them on, each tool that changes
   something waits for Allow or Block. The browser approves a hash of the exact text it shows;
   the computer checks it. No answer in 10 minutes, a stop or a lost channel blocks the call.
7. **Content never goes on the shared bus.** Event types starting `sessions.` are private, and
   carry state only. Alerts never carry session text.

## What it does not protect against

- **With typing on, remote use is a remote shell,** for whoever controls the page code the
  server sends (its operators, an intruder, Cloudflare). Such a page can also approve its own
  approvals: approvals guard against the agent, not against the server.
- **Feeds are not signed by the computer.** A relay that changes data can show a false
  transcript. It cannot fake an approval, because the browser hashes what it shows.
- **Masking is best effort.** Keys, tokens, passwords in links and `NAME=secret` lines are masked
  on the computer. A password written as plain words passes. Tool output can hold any file the
  agent read.

## Consequences

- The ops `sessions/*` and the feed topic `session` are part of the remote contract
  (`packages/remote/src/ops.ts`, `packages/protocol/src/sessions.ts`). Channel frames are
  versioned and kept for two minor releases.
- A page reads the computer's offered ops (`can()`), so a computer from before 0.18 hides
  Sessions.
- Servers relay session text like any feed: never stored or logged. A browser stream that falls
  behind is told so (`event: behind`) and closed, never left with a silent gap.

## Addendum (0.23.0)

Claude Code and Codex sessions use the same channel, routes, feed and approvals. A session host
speaks for a session it runs, and the background service speaks for a terminal session, from its
hooks. See [ADR 0005](0005-other-agents-run-mypis-work.md). Session ids carry the agent's prefix
(`claude:<uuid>`, `codex:<id>`). `SessionView.can` says what a page may do with each.
