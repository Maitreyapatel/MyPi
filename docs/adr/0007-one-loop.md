# ADR 0007: One loop: goal, try, check, keep, learn

Status: accepted (0.27.0).

## Context

By 0.26 MyPi did many things: memory across Pi, Claude Code and Codex, research runs, sessions from
anywhere, chats, teams and hand-offs. It was described as two products side by side, "remembers
how you work" and "runs experiments while you sleep", and the navigation had grown to match.

Looking at what was built showed three things.

- **Memory led the pitch, but rarely changed the outcome yet.** By MyPi's own counts, few of the
  notes it recalled were later cited or acted on.
- **The strongest part came second.** A run keeps a change only when its gain beats the noise of
  the metric, and MyPi runs that metric itself. Nothing else in the product is checked that hard.
- **Each feature kept its own words and its own place.** A person had to learn the parts before
  they could see what the whole was for.

The owner asked to step back and decide what MyPi is for before adding more.

## Decisions

1. **MyPi is one loop.** You give agents a goal. They try. MyPi checks the work, keeps what passed,
   and learns from it: goal, try, check, keep, learn. Two rules follow. Nothing counts until it is
   checked, and nothing checked is forgotten.
2. **Runs come first, and memory is their record.** A run is where the loop is whole: a goal,
   attempts, a check MyPi runs itself, and a rule for what is kept. Memory stays, as what the loop
   leaves behind. A note earns its place by being used, and use is counted the same way in every
   agent.
3. **Three things stay fixed,** whatever else changes around them.
   - **Sync, for one person and for teams.** Work is on this computer, in the person's own private
     workspace, or in a team ([ADR 0001](0001-open-client-closed-platform.md),
     [ADR 0004](0004-me-circle.md)). Something new works on a second computer and for a teammate,
     or says why it does not.
   - **Any agent.** Pi, Claude Code and Codex all work
     ([ADR 0005](0005-other-agents-run-mypis-work.md)). Pi stays the default.
   - **Names.** Commands, MCP tools and the background service's routes keep their names. The words
     a person reads on a page may change; what scripts, hooks and agents call does not. A name may
     gain an alias, and none is removed.
4. **Data keeps to the rules that protect older releases.** Migrations only add. There is no new
   note type: an older release cannot store one, so its sync would stop there. Routes gain fields
   and are not removed ([AGENTS.md](../../AGENTS.md), code rules).
5. **MyPi will not build these.**
   - **Its own agent loop.** It uses Pi's through the extension API, and drives Claude Code and
     Codex as they are.
   - **A chat gateway.** It does not put agents behind messaging apps.
   - **A desktop app.** The terminal and the local page in a browser are the app.
   - **A skills marketplace.** It does not host or sell packaged skills.
6. **Each step ships alone and is measured.** A step leaves the product better than it found it,
   and old links keep working. A change to recall or learning comes with a before and after
   ([AGENTS.md](../../AGENTS.md), product rule 6); a change to runs comes with the
   [research bench](../dev/research-bench.md).

## Consequences

- 0.27 is the first step. Run states and attempt results read in one vocabulary. Each attempt
  records its cause, the value it expected and the keep decision, so the record starts to fill.
  A note that Claude Code or Codex finds by searching and then cites is counted. The memory eval
  tools live in `evals/memory`.
- A request for something under decision 5 is answered with this record. So is a rename of a
  command, a tool or a route.
- Left for later, and not refused: reusable procedures built from what runs found, and syncing
  use counts between computers.
- How the pages are arranged around the loop is not decided here. Each later step brings its own
  record when it changes a decision in this one.
- `README.md` still tells the two-part story. It changes last, when the product matches this one.
