# ADR 0011: A first run, from goals MyPi finds and measures

Status: accepted (0.32.0).

## Context

Up to 0.31, Get started had six steps, and three of them were about memory and teams. Nothing
suggested a goal: the setup chat left finding a metric to an agent. A newcomer had to know what to
measure before MyPi could show what it does.

The parts for a goal finder were there, and none calls a model. `buildCommand()` reads
`package.json`, `Cargo.toml` and a Makefile. `checkCopy()` runs setup and a metric in a fresh copy.
`calibrate()` turns runs into noise, and `parseMetric()` reads the number. `research/launch` already
starts a run from a spec and its helper files.

## Decisions

1. **Three steps, the same ids.** Get started is Install, "An agent to do the work", and "Pick a
   repository and a goal". They reuse the progress ids `install`, `connect` and `research`, so the
   protocol and the servers do not change.
   - Locally, `connect` now means some agent can run: Pi has a model, or Claude Code or Codex is
     installed and signed in.
   - `session`, `learn` and `cloud` are still sent to the server, and show under "Later".
   - The card leaves when a first run ends with an attempt, as before.
2. **Goals from the repository's own tooling, with no model call.** `findGoals()` in
   `packages/research/src/goals.ts` reads Node, Python, Rust, Go and a Makefile. In order of
   preference, the candidates are:
   - make failing tests pass, a Build, and then the only candidate;
   - the repository's own benchmark;
   - test time, coverage, and lint problems.

   Each is a ready spec plus helper scripts under `.mypi/research/NAME/` (`goal-scripts.ts`). For
   a speed or count goal the tests are the check, and they are read-only.

3. **Measured before shown.** The tests run once first, in one fresh copy of HEAD. Each other
   candidate is then measured there three times, under one 6-minute limit for all of them.
   - One that fails, prints no number, takes over two minutes a measure, or varies by more than
     10% is dropped, with the reason.
   - A missing tool or package is a problem with its fix, not a goal.
   - At most three are shown, each with its value, its noise and its seconds per measure.
4. **Two routes, no new way to start.** `research/goals` (class `run`) answers when done, like
   `research/check`. `research/sample` makes the sample project in `~/mypi-sample`. A goal starts
   with `research/launch`, so it is an ordinary spec.
5. **`mypi try`, not a `mypi run` alias.** `mypi try` is the newcomer's command, in a terminal, and
   `#/start` is the same path in the browser. A `run` name for the `research` group would read
   `mypi run run NAME` and `mypi run start`. The docs say Runs; the CLI keeps `research`.

## What was left out

- **A goal list written by a model.** The setup chat stays the path for anything the detectors
  miss.
- **New progress ids,** or any other protocol or schema change.
- **Publishing.** The release, the website, pull requests and tags wait until GitHub can be used.

## Consequences

- New routes `research/goals` and `research/sample`, in `EXPOSED_ROUTES` and `OPS`. A paired
  browser needs full access for both.
- New command `mypi try`, and the page `#/start`. Nothing is renamed or removed.
- A server that counts `connect` now counts an agent that can run. Before 0.32 it meant learning
  from Claude Code or Codex was on.
- The helper scripts run with `node`. A run's PATH now ends with MyPi's own Node folder, after the
  person's own tools.
- No memory migration: `SCHEMA_VERSION` and `SCHEMA_COMPAT` do not change.
