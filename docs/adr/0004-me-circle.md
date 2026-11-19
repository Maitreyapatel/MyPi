# ADR 0004: Three circles, and your own notes on all your computers

Status: accepted (0.20.0). Supersedes in part ADR 0001 (decision 5) and ADR 0002 (the invariant
in its consequences).

## Context

The owner signed in and found that nothing synced. Three things kept it local:

- Only a Pi session made a repository join the private workspace. Claude Code and Codex users
  synced nothing.
- A project needed a git remote. Folders without one, and repositories without a remote, never
  synced.
- Notes about you and session summaries never left the computer. A new computer started without
  your preferences or the record of what you did.

Inside the private workspace, notes that looked personal were also held back, although only the
person sees that workspace.

## Decisions

1. **Three circles.** _This computer_: conversations and the archive, code, notes with a key or
   token, model keys and logins, and notes marked "this computer only". _Me_ (all your
   computers): the private workspace, with every project you work in, notes about you, summaries,
   notes kept from a team, research results. _Team_: notes of shared projects, the team handbook,
   research summaries and live runs, votes and comments.
2. **Plain sync to the private workspace.** Notes about you, kept notes and summaries live in one
   project per account, `me:`, in the private workspace. It is not end-to-end encrypted; the
   sign-in screen and the guides say the operators can read it. `cloud-sync-me off` keeps them on
   the computer.
3. **A project joins on any work.** `Memory.workIn` is called by Pi sessions, the hooks for Claude
   Code and Codex, research runs and `remember`. A signed-in client adds the project to the
   private workspace the first time; folders without a git remote wait for their first note.
4. **Project keys other than git addresses** (`keyKind` in `packages/protocol`). `gitroot:` is
   the first commit, `folder:` an id made at the first sync. `home:` is the home folder, and
   `legacy:unknown` holds notes from MyPi 0.4 that had no project. A plain folder with the
   name of one from another computer is linked only after the person says yes
   (`mypi cloud link`). A remote added later changes the key on the server and keeps the notes.
5. **The looks-personal check guards teams only.** In the private workspace such notes sync.
   Moving a project to a team (`team share --team`) first keeps them to the person's computers.
   The server refuses the move when another computer changed the project since (`seen`).
6. **The team handbook** (`handbook:` key, one per team) holds notes about the team. They are
   recalled in every project the team shares, below its own notes, never in private projects.
   The rules of team notes apply.
7. **Compatibility through API 3 and the server.** `TEAM_API` is 3. The server refuses `me:`
   records and summaries anywhere but the private workspace, and never lets `me:`, `home:` or
   `legacy:` move to a team. An API 2 client never receives summaries or projects without a git
   address. It cannot move a project to a team once the person has a `me:` project. A pushed op
   names the workspace the client believes in. If the project moved, the op is refused with
   `moved`, and the client checks it again.
8. **Topics and computers (0.22).** Each computer sends its topic names for the notes the server
   holds (`PUT /v1/topics/:project`, feature `topics`). The server keeps them per signed-in
   computer, outside the records: never pulled, never shown to teammates, never part of a note.
   The server also records which computer created a record, shown only on the person's own
   records. Neither changes the sync API (still 3).

## Consequences

- The operators of a server can read notes about you and session summaries in your private
  workspace. The guides, `SECURITY.md` and the sign-in screen say so.
- The team edition has no private workspace. There, notes about you and summaries stay on the
  computer, and shared projects still go to the team.
- The invariant in `AGENTS.md` now reads: notes about a person and session summaries leave the
  machine only for that person's private workspace. Transcripts and the archive never leave.
- After the upgrade, people already signed in start syncing at once, with a one-time notice.
  Notes kept on this computer before 0.20 stay there.
- Servers must follow the rules in decision 7. The stand-in server
  (`tests/helpers/fake-team-server.ts`) plays them, and hides what is new from API 2 clients.
