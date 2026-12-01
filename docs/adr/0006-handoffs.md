# ADR 0006: Hand-offs, an explicit copy of work in progress for teammates

Status: accepted (0.26.0). Amends ADR 0004 (decision 7: summaries never reach a team).

## Context

Teams shared lasting notes, but not work in progress. When one person stopped and another went
on, nothing told the second where the first left off: session summaries stay in the author's own
`me:` project (ADR 0004). The owner chose hand-offs as an explicit copy each time, over sharing
summaries in team projects by default, so the privacy promise of ADR 0004 holds.

## Decisions

1. **Summaries stay private.** No session summary is shared, now or later. A hand-off is a new
   record that its author makes on purpose, one at a time.
2. **A previewed copy.** `mypi team handoff` shows exactly what goes (goal, what was done, next
   step, open threads) and asks before sending. It is built from the session's summary with home
   folders written as `~`; a summary that seems to contain a key or token is refused, and one
   that may say something about the person shows a warning first.
3. **One team project, an optional person.** Kind `handoff` lives only in a team's project; the
   server refuses it in `me:` and private workspaces. `to` names one teammate, or nobody for the
   whole project. Only its author changes it; the author or a project owner deletes it.
4. **Seen where the work continues.** The recipient is notified, sees it on the Team page, and it
   comes with their first message in that project for 14 days, until they dismiss it. Agents never
   send hand-offs; there is no tool for it, and a paired browser cannot send one either.
5. **Compatible.** Feature `handoff`; no new API number. Clients from 0.20 store kinds they do not
   know and ignore them; clients before 0.20 never receive the kind.

## Consequences

- AGENTS.md says summaries leave only for the person's own workspace, and hand-offs as above.
- The Team page and the brief show hand-offs from the local copy of team records, so they work
  while signed out too.
