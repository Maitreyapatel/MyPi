# ADR 0010: Watch, a result measured again on a schedule

Status: accepted (0.31.0).

## Context

A research run ends with a result on a branch: a metric at a value, or an acceptance command that
passes. Up to 0.30 nothing looked at it again. A later commit could undo the gain, or break the
tests the run made pass, and nobody heard of it until someone measured by hand.

The parts to measure again were there: `checkCopy` makes a clean copy, runs setup and the metric,
and cleans up; `calibrate()` and `confirm()` give the noise and a paired verdict. There was no
scheduler: the research watchdog, in the leading service only, wakes paused runs and restarts
silent workers.

## Decisions

1. **A watch is set outside the spec.** `mypi research watch NAME` names a spec in
   `.mypi/research/`, a branch and a schedule (every N hours, or once a day at a time). Spec files
   are shared through git, and a MyPi before 0.31 refuses a spec with a section it does not know.
   A `# Schedule` section would break the spec for those teammates. Only Improve and Build specs can
   be watched; a spec's `# Check` runs too.
2. **How it measures and decides.** Each tick makes a fresh worktree of the branch head, copies the
   spec's support files, runs setup, then the metric, then the check, and removes the copy. The
   spec is read at that commit, so a committed change to it is used; a changed spec starts again
   from calibration. No model is called. The decision is one pure function:
   - The first tick calibrates: a few runs give the good value, the noise and the repeats.
   - A branch that has not moved is skipped.
   - A head worse than the good value by more than the threshold (twice the noise when the spec
     sets no minimum) is measured against the good commit in 3 interleaved pairs. It trips only
     when `confirm()` says worse. Pairs cancel out a machine that is busy right then.
   - A head better beyond the threshold becomes the good commit. Within the noise the good commit
     stays, so a slow creep still trips later.
   - A Build trips when acceptance fails twice in a row; once is called flaky.
   - A failing check trips. A setup, metric or git error makes the watch "could not measure".
     Every run goes in `measurements` with kind `watch` and the watch's id.
3. **Where it is scheduled.** The research watchdog, which runs only in the leading service, starts
   due watches. Each tick runs in a detached `mypi research watch-worker`, with the same claim and
   heartbeat as a run's worker, so a hand-over between releases never starts one twice. A missed
   tick is not replayed. A watch runs at most once an hour, a computer keeps at most 10, and only
   one measures at a time. A watch waits while a run is active in its repository.
4. **What it says.** A trip, or a spell of "could not measure", gives one Today item of the kind
   `watch` and one alert, `research.watch`. "Investigate it" starts an ordinary Investigate run,
   seeded with the commits between the good and the bad commit and the metric command. "It's fine"
   makes the new value the good one.
5. **It stays on its computer.** Watches are local rows. They need no protocol change and no
   feature flag: an older server refuses run kinds it does not know. Remote use shows them from
   anywhere, through the routes the local page uses.

## What was left out

- **A schedule in the spec.** See decision 1.
- **Syncing watches** to other computers or a team. They can follow if they prove their worth.
- **Answering from the alert.** A button in a phone alert would need a new kind of sign-in token
  sent through ntfy, which other people can read.

## Consequences

- Memory schema 21 adds the table `watches` and, for the second opinion, `tasks.checker` and
  `tasks.opinion`. The step is additive, and `SCHEMA_COMPAT` stays 14.
- New routes: `research/watches`, `research/watch`, `research/watch/now`,
  `research/watch/investigate`, `research/watch/accept` and `research/watch/remove`.
- `TodayKind` gains `watch`, and a page shows a plain label for a kind it does not know.
- Alerts about one item open that item: a run's page, or the watch's page.
