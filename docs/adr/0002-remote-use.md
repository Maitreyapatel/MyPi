# ADR 0002: Using a computer from the dashboard

Status: accepted (0.17.0).

## Context

The dashboard shows what a computer copies to the server: project notes, research results,
teams. Everything else MyPi knows stays on the computer, in `mypi ui`: notes about you, research
control, logs and transcripts, Ask MyPi, settings. (Superseded in part by
[ADR 0004](0004-me-circle.md): notes about you and session summaries now sync to your private
workspace.) People want one place to use MyPi, from any
browser, including their phone.

The server must not become a store of what stays on the computer. And neither a leaked password
nor a stolen cookie should be enough to act on someone's computer.

## Decisions

1. **Off unless the person says yes at that computer.** Per memory: off, view (read only) or full.
   Only the computer changes the mode (`mypi remote on`, `off`, or the question at `mypi login`).
2. **Live, never stored.** What only the computer has is read from it while someone looks,
   passed through the server, and never stored or logged there. The server keeps only which
   memories are linked, and records links and pairings, never what passes through. (Until 0.18
   this said it also recorded runs started remotely; it never did. The computer's own log does.)
3. **Each memory has its own key** (P-256, in `remote.json`). It registers its link and opens its
   stream only with a signature over a fresh challenge from the server. A device token alone
   cannot pose as a memory, read the calls sent to it, or answer them.
4. **Each browser is paired once, at the computer.** The browser makes a key it cannot export. A
   secret the person carries between the two screens (a one-click address on this computer, or a
   code typed at it) proves the browser's key to the computer and the computer's key to the
   browser, with HMAC. The server routes the pairing and never sees the secret.
5. **Every call is signed by a paired browser** and checked at the computer: the signature over
   the exact bytes, this daemon's nonce, a fresh time, an id not seen before. A retry gets the
   first answer; a call meant for an earlier daemon is refused before it runs.
6. **The computer decides what is allowed** (`packages/remote/src/ops.ts`). Every route the local
   page can call is classed once: read, change, run or never. Settings that decide what leaves
   the computer or where alerts go change only there. Folders named in a call must be projects
   the memory knows. Answers are masked for secrets.
7. **The same page.** The dashboard runs the client's own page for each computer, with a host that
   signs and relays calls (`apps/web/src/host.ts`).
8. **Reachable at login, optionally.** A systemd user unit (Linux) or LaunchAgent (macOS) starts
   the background service at login. Stopping it never stops research runs.

## What it does not protect against

- **Whoever controls the code the server sends** (its operators, an intruder, or Cloudflare, which
  carries its traffic). That code runs next to the browser's key and can use it. For a team server,
  that is the organisation's operators. That is why the team edition offers remote use only when
  its operators turn it on, and the sign-in question names the server.
- **Reading live data in transit:** the operators and Cloudflare can read it while it passes.
- **A paired browser in full mode can make the computer run code:** research runs run commands.
  View mode is for anyone who wants less.

## Consequences

- The invariant in `AGENTS.md` now reads: notes about a person and transcripts are never stored
  off the machine; with remote use on they pass through to browsers the person paired.
  Superseded in part by [ADR 0004](0004-me-circle.md), which lets notes about a person go to
  their own private workspace.
- `packages/protocol/src/remote.ts` is part of the contract. Servers must check keys as above and
  never store or log what they relay.
- The client's page must keep working with daemons two minor versions back; daemon routes stay
  additive.
