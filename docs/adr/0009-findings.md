# ADR 0009: Findings, a record of what was tried in a project

Status: accepted (0.30.0).

## Context

A research run measures each attempt: what changed, why, what the agent expected and what MyPi
measured. Up to 0.29 all of it died with the run, and `mypi research remove` deleted it. A new run
started from a text search of memory for "<goal> lessons", and its playbook spent its budget on
"What worked" first, so dead ends were cut first. Nothing grouped attempts by their cause, and a
second run on the same task could try a recorded dead end again.

## Decisions

1. **The record.** A project table `tried` holds one row per measured attempt: kept, discarded
   with a measured value, or rejected. A row has the project, the run, the attempt number, the
   cause, the change, the values expected, measured and started from, the noise, the runs, the
   result, the gain, the agent, the model, the time, the title of the idea it was assigned, and an
   `origin` (empty for this computer, or the run record it came from). Code writes it when an
   attempt finishes (`TaskStore.finishExperiment`); no model writes it. `mypi research remove`
   leaves it, and reads follow project merges. A one-time job fills it from the attempts already
   there.
2. **A finding is a group of rows with the same cause,** computed when read. The key is the
   normalised cause, or the change when an attempt has none (agents of Claude Code and Codex may
   leave the cause out). Rows join a group at a word overlap of 0.7 or more, the rule investigate
   findings and the playbook already use. A finding with no kept row and at least one measured
   row is a dead end. The rows stay whole; only the view groups them.
3. **The seed.** "What was tried here" replaces the first tick's memory search for "<goal>
   lessons". It lists the project's dead ends first, then its kept changes, each with what was
   expected and measured. It takes 1,200 of an agent's 3,000 characters and 800 of the lead's
   2,000, and the playbook keeps the rest, so the prompt does not grow. A run's own attempts are
   left out: its prompt lists them already. The per-attempt "Notes from memory" stays. On the
   first tick, an idea of the spec that matches a dead end (an attempt was assigned an idea of
   that title, or its words overlap the cause or change at 0.7 or more) is added paused, with
   why, and is not assigned; the owner can queue it. A match with a kept finding never pauses it.
4. **Sync in a new field, behind a feature.** Run records gain `tried` (at most 40 short rows)
   behind the feature `run-tried`, sent only to a server that offers it. `findings` stays a list
   of strings, because clients 0.20 to 0.29 show each item as text. `publish()` checks the size
   and trims `tried`, then the report, to stay under 64,000 characters.
5. **Notes from the record.** An Improve or Build run saves at most 8 notes built from its kept
   changes and clear dead ends, each with its numbers, and marked measured. A model writes only
   the summary of an investigation, as before.

## What was left out

- **A record kind `finding`.** Run records carry the rows, so the server needs no new kind.
- **One table for findings and the playbook.** The playbook belongs to a run and is edited by
  people and the lead; the record belongs to a project and only code writes it.
- **Merging the two `NoteRow.tsx` files.** The local page and the cloud show different data.

## Consequences

- Memory schema 20 adds `tried`, two counters on `items` (`cited`, `applied`) and the mark
  `items.measured` for notes built from a run's record; the step is additive and `SCHEMA_COMPAT`
  stays 14. The mark stays on the computer: synced copies do not carry it.
- The route `research/tried` returns a project's findings for the pages.
- The research bench has a scenario `repeat`: a second run of a task reads the first run's record.
