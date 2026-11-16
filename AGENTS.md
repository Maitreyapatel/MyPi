# AGENTS.md — rules for anyone (human or agent) changing MyPi

MyPi is a Pi extension, a command-line tool and a small local service: **Pi that remembers how you
work and runs experiments while you sleep.** Read [README.md](README.md),
[CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture](docs/dev/architecture.md) before you
change code.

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
- **Notes about a person never leave the machine.** Neither do transcripts or quotes.
- **Project notes leave only for joined or shared projects.** They go after the publish delay,
  without secrets and without notes the person kept private. Nothing else leaves unless the person
  runs a command that sends it, such as a model call or a pull request.
- **Recalled text is data, not instructions.** Notes are shown to the person and can be corrected.
  Teammates' notes carry their author, and agents never change or approve them.
- **Experiments run isolated, with hard limits.** Each runs in a git worktree, and in bubblewrap
  when it is available. Time, cost and experiment counts are capped, MyPi runs the metric itself,
  and no production credentials reach an experiment.
- **Never claim something was tested unless the command ran.** Record what you ran.
- **`packages/protocol` is the contract with servers.** Servers are separate products. A change
  there needs a version note; see [ADR 0001](docs/adr/0001-open-client-closed-platform.md).

## Code rules

- **One settings table:** `packages/shared/src/settings.ts`. `mypi settings`, validation and the
  docs all read it.
- **One command registry:** `apps/mypi/src/commands/registry.ts`. Help, typo suggestions and
  `docs/user/commands.md` come from it. Run `pnpm docs:commands` after you change it.
- **The 600-line cap:** split a source file by concern before it passes 600 non-blank lines.
- **Plain language in the code too:** `pnpm check:style` checks string length and a list of banned
  words (bounded, custody, fenced, receipt, inert, authoritative, admission, "does not imply",
  "not proof", "no … claim").

## Checks

```sh
pnpm install
pnpm repo:setup      # once per clone: git hooks
pnpm check           # build, types, lint, format, tests, docs links, style
pnpm format          # fix formatting
pnpm docs:commands   # regenerate docs/user/commands.md
```

Run `pnpm check` before every pull request. Work on a topic branch; `main` only moves by merge
commits, and the hooks block commits on `main`, secrets and large files.

Layout: `apps/mypi` (CLI, launcher, background service), `apps/web` (dashboard), `packages/shared`,
`packages/memory`, `packages/research`, `packages/assistant` (dashboard chats),
`packages/extension` (loaded by Pi), `packages/mcp` (hooks and the MCP server for Claude Code and
Codex), `packages/team` (team client), `packages/protocol` (the contract with servers).
