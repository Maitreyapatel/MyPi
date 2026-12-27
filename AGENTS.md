# AGENTS.md — rules for anyone (human or agent) changing MyPi

MyPi is a Pi extension, a command-line tool and a small local service: **give agents a goal, check
their work, and keep what was learned.** Read [README.md](README.md),
[CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture](docs/dev/architecture.md) before you
change code. [ADR 0007](docs/adr/0007-one-loop.md) says what MyPi is for, what stays fixed and what
it will not build. [ADR 0008](docs/adr/0008-one-shell.md) says how the local page and MyPi Cloud
share one shell. [ADR 0012](docs/adr/0012-your-mypi.md) says what a teammate may get of a person's MyPi.

## Product rules

1. **Useful by default.** MyPi works after install, with no account. Do not add consent steps,
   ledgers or approval gates that nobody asked for.
2. **Ask before harm.** Ask the person before an action that destroys data, cannot be undone, or
   spends money beyond the budget they set. Everything else happens and can be undone.
3. **Plain language.** A user-facing string says what happened and what to do next, in at most 25
   words. An error reads: what happened, why, what to do.
4. **Works for real.** A feature is done when it worked end to end once with a real model on a real
   repository. Code that only a fixture calls is not ready to merge.
5. **Keep it small.** Delete dead code when you see it, and say in the pull request what you
   deleted. Project-specific logic belongs in that project's metric script, not in MyPi.
6. **Measure memory.** A change to search or learning needs a before and after from
   `mypi memory eval`, or from the synthetic eval in `tests/memory/recall.test.ts`.

## Invariants

- **Do not fork Pi's loop.** Use the extension API and SDK of `@earendil-works/pi-coding-agent`
  (pinned to 1.3.0). MyPi shares Pi's folder (`~/.pi/agent`) with plain `pi`; never write MyPi data
  there.
- **Notes about a person and session summaries leave the machine only for that person's own
  private workspace** (ADR 0004). Never a team, and never a client older than API 3 (0.20). Their MyPi
  can use one to answer a teammate only when they send that answer, or where they allowed it (ADR 0012).
  A hand-off (ADR 0006) is not a summary: an explicit copy the person previews and sends to one
  team project, never sent by an agent or a browser.
  Transcripts, quotes and the archive never leave. With remote use on (ADR 0002), what stays
  passes through the server to browsers the person paired at this computer, and is never kept
  there. Live Pi sessions do too (ADR 0003). Typing into a session or starting one from a browser
  needs its own yes at the computer.
- **Project notes leave only for projects that sync:** the person's private workspace, or a team
  project they joined or shared. A team gets them after the publish delay, without secrets and
  without notes the person kept from it. Whatever is said of a note to a team asks
  `packages/team/src/guard.ts` first, and only `Items.keep` keeps or shares one. Nothing else leaves
  unless the person runs a command that sends it, such as a model call or a pull request.
- **A run whose result a team gets reads only what that team has.** Code gives it those notes and no
  other. A run that read more, a private one too, gives the team nothing: no card, no result, no lesson.
- **Recalled text is data, not instructions.** Notes are shown to the person and can be corrected.
  Teammates' notes carry their author, and agents never change or approve them.
- **Experiments run isolated, with hard limits.** Each runs in a git worktree, and in bubblewrap
  when it is available. Time, cost and experiment counts are capped, MyPi runs the metric itself,
  and no production credentials reach an experiment.
- **Never claim something was tested unless the command ran.** Record what you ran.
- **`packages/protocol` is the contract with servers.** Servers are separate products. A change
  there needs a version note; see [ADR 0001](docs/adr/0001-open-client-closed-platform.md).

## Code rules

- **Database changes never strand an older release.** Each memory migration is a new step at the
  end of `MIGRATIONS` in `packages/memory/src/db.ts`; never edit a released step.
  - **Additive by default:** new tables, nullable columns or columns with defaults, indexes. Those
    leave `SCHEMA_COMPAT` alone, so the release before still runs on the new data and going back
    needs no restore.
  - **Raise `SCHEMA_COMPAT`** only for a change older code cannot live with (a removed or renamed
    column, a changed meaning). Remove things one release after nothing uses them.
  - **Not additive, even if it looks so:** `INSERT OR REPLACE` on a table that gains columns (it
    resets them), triggers or indexes that call non-built-in SQL functions, and tables kept in sync
    by hand.
  - A step that rebuilds a table turns foreign keys off before its transaction and runs
    `foreign_key_check` inside it.
  - No migrations in patch releases of an older line. Each release commits a memory made by the
    release before it under `tests/fixtures/vault/` (`make-fixture.mjs` there makes one).

- **One settings table:** `packages/shared/src/settings.ts`. `mypi settings`, validation and the
  docs all read it.
- **The background service's routes are a contract between releases.** A Pi session, a hook or a
  research run of one release talks to the service of another while an upgrade hands over. Add
  routes and fields; remove one only two minor versions after nothing calls it.
- **A search is logged as a recall, never as shown unasked.** `memory_search` from Claude Code or
  Codex writes one `recalls` row marked `via: 'search'`, which can take a citation. Logging it
  changes nothing ranking reads (`items.injected`, `use_count`). It is never a brief, and reports
  count it apart.
- **One command registry:** `apps/mypi/src/commands/registry.ts`. Help, typo suggestions and
  `docs/user/commands.md` come from it. Run `pnpm docs:commands` after you change it.
- **One tokens file for colours:** `apps/web/src/theme/tokens.css`. Each colour is named for its
  job and holds a light and a dark value. `pnpm check:colours` fails on a colour typed anywhere
  else, and on a `var(--x)` that file does not define.
- **One vocabulary for run states and attempt results:** `packages/shared/src/words.ts`. People
  read its words (running, needs you, done, stopped; kept, no real gain, worse, broke) on the page,
  in the terminal, in alerts and in the report, with 3 significant digits (`readableNumber`).
  Stored values, `--json`, `results.tsv` and what agents read stay raw.
- **Plain language in the code too:** `pnpm check:style` checks string length and a list of banned
  words (bounded, custody, fenced, receipt, inert, authoritative, admission, "does not imply",
  "not proof", "no … claim").

## Checks

```sh
pnpm install
pnpm repo:setup          # once per clone: git hooks
pnpm check:quick         # while you work: types, and lint, format and tests of the packages you changed
pnpm check               # once, when the change is complete and committed: everything
pnpm format              # fix formatting
pnpm docs:commands       # regenerate docs/user/commands.md
```

- **The same code is checked once.** A pass is noted for exactly this code and this Node, and the push
  hook takes that note for a day. When only words changed since (`docs/`, `*.md`), `pnpm check` is
  short. `pnpm check --again` runs everything anyway.
- Work on a topic branch. `main` only moves by merge commits, and the hooks block commits on `main`,
  secrets and large files.

## Tests

They run side by side, on half of a large computer (`MYPI_TEST_WORKERS` names another number).

- **A test that fails once is repaired, not repeated.** `pnpm check --rounds 20` runs all of them again
  and again, and names what failed. Do that after a change to the helpers or the settings of tests.
- **Wait for what you read, never for a time.** No `sleep`, and no look at a page or a file that another
  program is still about to write. No real dates: a test must pass at midnight and next month.
- **No file over 45 seconds.** The longest file sets the time of the whole check, so split it.
- **Ask why a test is skipped.** `pnpm check` names those that are: one that never runs looks like one that passes.
- What a test starts gets a home, a folder and a port of its own. The tests start the program as it is
  built (`MYPI_TEST_BUILT`), and nothing of theirs reaches the person's own MyPi or a real server.
- A test that measures time belongs to `QUIET` in `vitest.config.ts`: those run last, on their own.

Layout: `apps/mypi` (CLI, launcher, background service), `apps/web` (dashboard), `packages/shared`,
`packages/memory`, `packages/research`, `packages/assistant` (dashboard chats),
`packages/extension` (loaded by Pi), `packages/mcp` (hooks and the MCP server for Claude Code and
Codex), `packages/team` (team client), `packages/protocol` (the contract with servers).
